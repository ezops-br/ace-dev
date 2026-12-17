#!/bin/sh
# Starts ACE on this computer with Docker Compose. The first run writes .env, starts everything and
# makes the first account. Later runs start ACE again. See "Run it" in README.md.
set -eu

cd "$(dirname "$0")"

SERVER=http://127.0.0.1:3000
WEB=http://127.0.0.1:5173

fail() {
  printf '%s\n' "$@" >&2
  exit 1
}

# 1. What this script needs. Docker must answer before anything asks it about the volume: a stopped
# Docker must not look like a missing volume.
command -v docker >/dev/null 2>&1 ||
  fail "Docker is not installed. See \"Requirements\" in README.md, then run ./start.sh again."
docker compose version >/dev/null 2>&1 ||
  fail "Docker Compose is not installed. See \"Requirements\" in README.md, then run ./start.sh again."
command -v curl >/dev/null 2>&1 ||
  fail "curl is not installed. See \"Requirements\" in README.md, then run ./start.sh again."
if ! problem=$(docker info 2>&1 >/dev/null); then
  fail "Docker is not answering. Start Docker, then run ./start.sh again." "$problem"
fi

# Two ./start.sh at once in this folder: the second waits for the first, then goes on. Compose does
# not take two "up" of one project at the same time. The lock names the run that holds it, so a lock
# left by a run that was killed is taken over.
lock=.start.lock
tmp=
until ln -s "$$" "$lock" 2>/dev/null; do
  holder=$(readlink "$lock" 2>/dev/null) || continue
  if ! kill -0 "$holder" 2>/dev/null; then
    rm -f "$lock"
    continue
  fi
  [ -n "${told:-}" ] || echo "Another ./start.sh is running in this folder. Waiting for it to end."
  told=1
  sleep 2
done
trap 'rm -f "$lock" ${tmp:+"$tmp"}' EXIT
trap 'exit 1' HUP INT TERM

# Without .env every compose command stops, so a run before .env gives compose stand-in values.
compose() {
  if [ -f .env ]; then
    docker compose "$@"
  else
    POSTGRES_PASSWORD=x ACE_SECRET_KEY=x docker compose "$@"
  fi
}

taken() {
  fail "Port $1 of this computer is in use by another program, so ACE can not use it." \
    "Stop that program, then run ./start.sh again."
}

# Whether something listens on 127.0.0.1:$1. It opens a TCP connection and sends no HTTP request
# (curl may answer Telnet negotiation): an HTTP answer would not tell who is there. Prints "used"
# or "free"; returns 1 when it can not tell.
listener() {
  status=0
  connects=$(curl -q --noproxy '*' -s -o /dev/null -w '%{num_connects}' --max-time 2 "telnet://127.0.0.1:$1" </dev/null 2>/dev/null) ||
    status=$?
  if [ "${connects:-0}" -gt 0 ] 2>/dev/null; then
    echo used
  elif [ "$status" -eq 7 ] && [ "$connects" = 0 ]; then
    echo free
  else
    return 1
  fi
}

# Whether the running container of $1 is this folder's own and publishes $2 only on 127.0.0.1:$2.
# A Compose project of the same name in another folder is not this ACE. Returns 1 when it is not,
# and 2 when Docker did not answer: then nobody knows who holds the port.
ours() {
  id=$(compose ps -q "$1" 2>/dev/null) || return 2
  [ -n "$id" ] || return 1
  folder=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$id" 2>/dev/null) ||
    return 2
  ports=$(docker port "$id" 2>/dev/null) || return 2
  [ -d "$folder" ] && [ "$(cd "$folder" && pwd -P)" = "$(pwd -P)" ] &&
    [ "$(printf '%s\n' "$ports" | sed -n "s|^$2/tcp -> ||p")" = "127.0.0.1:$2" ] || return 1
}

# Before .env and before anything starts: a port that another program holds stops this run here.
# ACE's own running services keep their ports, so a later run goes on.
for published in app:3000 web:5173; do
  service=${published%:*} port=${published#*:}
  use=$(listener "$port") ||
    fail "Could not check whether port $port of this computer is free." \
      "Check that curl can connect to 127.0.0.1, then run ./start.sh again."
  if [ "$use" = used ]; then
    owner=0
    ours "$service" "$port" || owner=$?
    [ "$owner" -ne 2 ] ||
      fail "Could not check whether port $port of this computer is held by this ACE." \
        "Check that Docker is running, then run ./start.sh again."
    [ "$owner" -eq 0 ] || taken "$port"
  fi
done

# 2 and 3. .env holds the database password and the secret key. It is written once, never again.
if [ ! -f .env ]; then
  # The real name of this Compose project's database volume.
  volume=$(compose config | awk '
    /^volumes:/ { top = 1; next }
    top && /^[^ ]/ { top = 0 }
    top && /^  pgdata:/ { mine = 1; next }
    mine && /^  [^ ]/ { exit }
    mine && /^    name:/ { print $2; exit }')
  [ -n "$volume" ] || fail "Could not read the name of the database volume from compose.yaml."
  if docker volume inspect "$volume" >/dev/null 2>&1; then
    fail "This folder has no .env, but its database already exists (Docker volume $volume)." \
      "ACE never makes a new password for a database that exists. This happens when:" \
      "- the database was made before ./start.sh, with the password \"ace\", or" \
      "- the .env of this folder was lost." \
      "See \"A database with no .env\" in README.md, then run ./start.sh again."
  fi
  random() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
  tmp=".env.$$"
  (umask 077 && printf 'POSTGRES_PASSWORD=%s\nACE_SECRET_KEY=%s\n' "$(random)" "$(random)" >"$tmp")
  # ln fails when .env exists, so .env appears whole, and never over another one.
  if ln "$tmp" .env 2>/dev/null; then
    echo "Wrote .env with a new database password and secret key. Keep it: ACE needs it to open its database."
  fi
  rm -f "$tmp"
  [ -f .env ] || fail "Could not write .env in $(pwd)."
fi

# 4. Build and start. The server starts only after the migration succeeded.
if ! docker compose up -d --build; then
  case $(docker compose ps -a --format '{{.ExitCode}}' migrate 2>/dev/null) in
    '' | 0) ;;
    *) echo "The migration failed. Its log: docker compose logs migrate" >&2 ;;
  esac
  # Another program can take a port between the check above and the start. Only a port that is
  # surely not ACE's is named; when Docker does not answer, the failure stays general.
  for published in app:3000 web:5173; do
    service=${published%:*} port=${published#*:}
    if [ "$(listener "$port")" = used ]; then
      owner=0
      ours "$service" "$port" || owner=$?
      [ "$owner" -ne 1 ] || taken "$port"
    fi
  done
  fail "ACE did not start."
fi
# Docker can start a container without its port when another program holds that port. The checks
# below would then reach that program. Stopping the container lets the next run take the port.
for published in app:3000 web:5173; do
  service=${published%:*} port=${published#*:}
  if [ "$(docker compose port "$service" "$port" 2>/dev/null)" != "127.0.0.1:$port" ]; then
    docker compose stop "$service" >/dev/null 2>&1 || :
    taken "$port"
  fi
done

answers() {
  [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$1")" = 200 ]
}
# A bounded wait, like the /ready loop in .github/workflows/ci.yml.
wait_for() {
  tries=0
  until answers "$1"; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || return 1
    sleep 1
  done
}

# 5. The server.
if ! wait_for "$SERVER/ready"; then
  docker compose logs app >&2
  fail "The server did not answer $SERVER/ready within 60 seconds. Its log is above."
fi

# 6. The web, through its proxy to the server, before the seed: the password is shown only once.
if ! wait_for "$WEB/api/sign-in"; then
  docker compose logs web >&2
  fail "The web did not answer at $WEB within 60 seconds. Its log is above." \
    "No account was made yet. Run ./start.sh again once the web works."
fi

# 7. The first account. Its password is shown on the first run only.
seeded=$(docker compose exec -T app npm run --silent seed) || fail "Could not make the first account."
printf '%s\n\n' "$seeded"

# 8.
echo "ACE is running at $WEB"
# A later run: the seed already said how to choose a new password.
case $seeded in
  "Already seeded"*) ;;
  *)
    echo "Open this address and sign in with the credentials above."
    echo "Next: My computers → Connect a computer."
    ;;
esac
echo "Stop ACE: docker compose stop. Start it again: ./start.sh"
