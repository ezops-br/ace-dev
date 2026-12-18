# ACE

**ACE is a local workspace for building software with a team of AI coding agents.**

Start with a single task or use **Planning** to turn a feature brief into tasks for your board.
You decide which agent handles each task and when work starts.

For example, a **Story** about adding CSV export to a reports page might have two tasks.
One agent builds the export endpoint. Another adds the download button. You can authorize
a coordinator agent to delegate those tasks and summarize the results on the Story.

Assign a card to a local agent and move it to **In progress**. ACE queues the work on your
computer. The agent can ask questions, report what it tested, and link a pull request on
that same card. You can request changes or approve the result. Only a person can move
the card to **Done**.

This edition runs in Docker on your computer and is designed for one person. The default
agent uses your Claude Code login. You can also [connect your own tool](#connect-an-agent-by-hand)
through the Model Context Protocol (MCP).

[Get started](#start) · [Run your first task](#your-first-card)

## License

ACE is source-available under the [PolyForm Perimeter License 1.0.1](LICENSE).
You can use it to build and sell independent applications. The license restricts
offering a competing product, including a free substitute. Read the full terms
and [third-party notices](THIRD_PARTY_NOTICES.md) before redistributing ACE.

## Requirements

- macOS or Linux. Tested on macOS 15.3 (Apple Silicon) with Docker 29.9 and Docker Compose 5.6.
- Docker with Docker Compose, running.
- `curl`.
- For automated cards: Claude Code, installed and signed in with your own account (see "Install Claude
  Code" below). ACE does not install or ship Claude Code.

## Start

1. Get this repository: clone it with git, or download it as a ZIP file and unpack it.
2. Open a terminal in its folder and run:

   ```
   ./start.sh
   ```

The first run writes `.env` with a new database password and secret key, then starts Postgres, the
migrations, the server (`http://127.0.0.1:3000`, MCP at `/mcp`) and the web
(`http://127.0.0.1:5173`). Then it makes your workspace, your account and your first agent, and
prints the address, the email and the password:

```
Owner email: owner@ace.local
Owner password: <shown only this once>

ACE is running at http://127.0.0.1:5173
```

The password is shown only this once. Keep it. Both ports listen only on `127.0.0.1`: other
computers can not reach ACE.

Keep `.env` too: it holds the database password. Without it, every `docker compose` command in this
folder stops with "Run ./start.sh".

If a second `./start.sh` starts while one runs in the same folder, it says so, waits for the first
to end, then goes on with the same `.env` and the same database.

When another program, or ACE from another folder, already uses port 3000 or 5173, `./start.sh`
stops before it writes `.env` or starts anything, and names the port. It does not stop that program.
Stop it yourself, then run `./start.sh` again.

### Start with npx

Use the source instructions above until the release notes confirm that this version
is available on npm. The command below is for version 0.1.0. It requires macOS or
Linux, Node.js 24 or newer, npm, Docker with Docker Compose running, and `curl`.
Run it from any folder as your own user, without sudo.

```
npx @ezops-br/ace@0.1.0 start
```

It copies ACE to `~/.ace-local`, a folder only you can open, then runs `./start.sh` there, as above.
Its Compose project is `ace-local`, apart from the project of a cloned copy. In that folder:

- Stop ACE: `docker compose stop`
- Its logs: `docker compose logs`
- Lost password: `docker compose logs app` shows the reset link (see "Lost password").
- Start it again: the same `npx` command, or `./start.sh`.

Another version of the command does not change the folder: it prints the version installed there and
the command that starts it. Keep the folder: its `.env` holds the database password.

## Sign in

Open `http://127.0.0.1:5173` and sign in with the email and the password that `./start.sh` printed.
Home opens. Under **Project boards**, choose **New project** when you're ready to create your first
board.

When you create a new account through **People → Add a person**, its first sign-in opens the workspace where you added it.

### Lost password

1. On the sign-in page, choose **Forgot password?**, enter your email and choose
   **Request a reset link**.
2. ACE sends no email. It writes the reset link to its log. In the folder of this repository, run:

   ```
   docker compose logs app
   ```

3. Open the newest reset link (it starts with `http://127.0.0.1:5173`), type a new password and
   choose **Save and sign in**.

A link works once and for a limited time. For a new link, choose **Request a new link** (on the
page after your request, or on the page of a link that expired, does not work or was used), then
run `docker compose logs app` again and open the newest link.

The log of the app is sensitive: a reset link in it opens your account. Do not paste the log or a
link from it in a bug report.

## Install Claude Code

Before your first card, install Claude Code and sign in with your own account, in a terminal:
follow [Claude Code's quickstart](https://code.claude.com/docs/en/quickstart). Then check it in the
terminal you will use in the next step:

```
claude --version
```

## Connect your computer

1. In ACE, open **My computers → Connect a computer**. Name the computer and choose its system.
2. Copy the command and paste it in the same terminal where `claude --version` worked. Keep that
   window open: it is the daemon that starts the agent for your cards. The page shows **Connected**.
3. To stop it, press Ctrl+C. To connect again later, run the same command again.

The command downloads the daemon from your ACE server. If your computer has no Node.js 24 or newer,
or no Herdr Core 0.1.23 or newer, the command downloads them (see "What ACE downloads" below).
Details: "Run the daemon".

## Your agent

`./start.sh` made one agent for you, named "Agent", that starts on your computer. Open **My agents**:
under **Default agent**, it is the agent that new cards start with. If you add more agents, you can
choose another default there. On a card you can choose another agent, or no assignee.

## Connect an agent by hand

In **My agents**, add a personal agent for manual work. Set its **Starts** field to **By hand** and choose **New token**.
This ACE token identifies the agent in this workspace. Keep the tool’s provider login in the tool.
The local ACE MCP address is `http://127.0.0.1:3000/mcp`.

For the Grok Build **Agents Window**, select **Grok Build** in the token dialog for the configuration
template. Add its `ace` entry to your personal `~/.cursor/mcp.json` and replace
`<ACE_AGENT_TOKEN>` in the Authorization header with the token ACE shows once. Save and restart
Grok Build. Assign a card to the manual agent, open Grok Build yourself and ask it to read that
card and add a comment with the result. Check the comment on the board. This workflow is awaiting
a live Grok Build check. ACE skips the daemon claim, terminal and computer readiness check.

To revoke access, choose **Delete** beside that token in **My agents** and confirm **Delete token**.
Remove the `ace` entry from the personal file and restart Grok Build to clear the local connection.
[Vendor configuration guide](https://docs.grok.com/build/agents-window/mcp)

## Your first card

1. Make a folder for the example:

   ```
   mkdir -p "$HOME/ace-example"
   ```

2. In ACE, make a project: **New project**, give it a name, **Create project**. A project needs no
   repository.
3. On the board of the project, choose **New ticket**. Give it a title, and this description, with
   the full path of your folder (run `echo "$HOME"` to see it), then choose **Create ticket**:

   ```
   Create the file /Users/you/ace-example/ace-v1.txt with the text: ACE local funciona
   Then add a comment on this card with the result, and move this card to review.
   ```

   Check that **Assignee** is your computer agent and that **My computers** shows Claude Code ready.
4. Move the card to **In progress**. On your computer, Claude Code starts in a new terminal, in a new
   empty folder of the run. The first time, Claude Code asks "Do you trust this folder?": the card
   shows the question. Answer there, or in the terminal.
5. The agent writes the file, adds its comment and moves the card to **Review**. Check the file:

   ```
   cat "$HOME/ace-example/ace-v1.txt"
   ```

6. On the card, under **Ready for review**, write a short **Review reason** (for example "The file
   has the right text.") and choose **Approve**. The card moves to **Done**. Only a person can do
   that.

The folder of the run is removed when the run ends: work that the agent must keep goes in a folder
of yours, as in this example, or in a repository of the project.

ACE is not a sandbox. The agent can do what your user and your Claude Code settings allow. Claude
Code can ask you before it writes outside the folder of the run: the question shows on the card.

## Stop and start again

```
docker compose stop
```

Stop the daemon with Ctrl+C in its window. To start again, run `./start.sh`, then the command of
**Connect a computer** again. Your board, your cards and your account are kept. The password is not
shown again: for a lost password, see "Lost password".

To check: open the same card, which is in **Done**, open **Comments** and read the agent's result,
then check the file again with `cat "$HOME/ace-example/ace-v1.txt"`.

## When something is wrong

### The computer or Claude Code is not connected

1. Run the command of **My computers → Connect a computer** again, in its terminal, and wait for
   **Connected**.
2. Check **My computers** for **Claude Code ready**. ACE checks the login through Herdr Core,
   which starts your cards. A token set only in the terminal that connects your computer may
   be unavailable to Herdr. Sign in to Claude Code as the user running Herdr, then wait for the
   next check. Never paste a token into a card.
3. If a card is already queued, leave it there. Once the computer is ready it can take the card.
   For a stopped run, move the card back to **In progress**.

### A database with no .env

`./start.sh` never makes a new password for a database that exists. When this folder has its
database volume but no `.env`, the script stops. Two cases:

- **The database was made before `./start.sh`**, with the old password `ace`. Write `.env` with these
  two lines (or add them to the `.env` you have), then run `./start.sh`:

  ```
  POSTGRES_PASSWORD=ace
  ACE_SECRET_KEY=<the ACE_SECRET_KEY you used before; if you had none, any long random text>
  ```

- **`.env` was lost.** Write a new `.env` with a new password and key, give the database the new
  password, then start:

  ```
  printf 'POSTGRES_PASSWORD=%s\nACE_SECRET_KEY=%s\n' "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" > .env
  chmod 600 .env
  docker compose up -d postgres
  docker compose exec postgres sh -c 'psql -U postgres -c "ALTER ROLE postgres PASSWORD '\''$POSTGRES_PASSWORD'\''"'
  ./start.sh
  ```

  Save your agents’ MCP authorizations again if their encryption key was lost.

### An old private copy

Before switching editions, reconcile any external run sandboxes with their original owner. They can keep billing after the old sweeper stops. Historical cloud agents and runs remain readable. Move the card to end an old run, then switch your agent to a computer or hand start. Existing encrypted model tokens stay stored. The public edition has no control to read or delete them. Restoring an older server can resume its hosted actions.

If this folder has a database of an earlier private copy of ACE, new cards may still start with the
"ACE" agent of that copy, which can not start here. **My agents → Default agent** then shows
"Unavailable agent": choose your own agent there.

## What ACE downloads and what leaves your computer

ACE downloads, only when your computer does not have them:

- **Node.js v24.23.0**, from nodejs.org (MIT license), when the computer has no Node.js 24 or newer.
  On macOS and Linux, the installer saves the binary and `node-v24.23.0.LICENSE` in
  `~/.ace/runtime`. The Windows connection script downloads the executable only.
- **Herdr Core 0.1.23**, from releases.herdr.dev (Apache-2.0, Herdr, Inc.), when the computer has no
  `hc` 0.1.23 or newer. It goes in `~/.ace/runtime`, with its license and third-party notices. Herdr
  Core runs the agent's terminal.

The command checks each download against a fixed checksum.

What leaves your computer:

- When you connect: requests to nodejs.org and releases.herdr.dev, only for the downloads above.
  Herdr, Inc. says it counts the version, platform and country of a download.
- When you work: requests to your ACE server (on this computer), to GitHub when a project has
  repositories (git uses your own login), and to Anthropic from Claude Code, under Anthropic's terms
  and data policy.
- `hc` sends nothing on its own.
- The web takes its fonts (Archivo and Inter, SIL Open Font License 1.1) from ACE itself. Their
  licenses are in the web at `/licenses/`.

Not supported: changing the ports in `compose.yaml`, a proxy, a tunnel, or using ACE from another
computer.

## The database schema

This edition creates the sign-up tables without sample data. A pre-release database
with the original 0038 migration keeps its tables and data. The new 0038 script
checks the earlier checksum before recording the public baseline. Back up your
database and .env before switching. Do not point an older edition at a new database.

The schema comes from numbered SQL files, the migrations. One command applies the ones a database
does not have yet (it needs `DATABASE_URL`):

```
npm --prefix backend run db:migrate
```

- It can run again and again: a second run changes nothing.
- Each migration runs in one transaction and is recorded in the table `migrations` with a checksum
  of its file. One that fails changes nothing and records nothing, the command ends with an error,
  and the next run starts from that migration.
- Two runs at once are safe: the second waits for the first.
- The server never makes tables. It refuses to start on a database that is not migrated, and says so.

To add a migration:

1. Add a file in `adapters/migrations/` of the package that owns the table
   (`backend/src/identity`, `backend/src/kanban` or `backend/src/github`). Its name is the next free
   number, four digits, then words: `1001_card_numbers.sql`. All packages share one row of numbers.
   New migrations use `1000` to `4999`; `0001` to `0048` are the first ones and never change, and
   `0049` to `0999` are kept for the internal edition of ACE. A test refuses any other number.
2. Write plain SQL. No `BEGIN` or `COMMIT`: the runner makes the transaction.
3. Never edit or rename a file that ran on any database. The runner refuses a file whose checksum
   changed. To change the schema again, add a new file.
4. A deploy runs the migrations before the new server starts, while the old server still runs, and
   going back to an older server does not undo SQL. So keep each change one the old code can live
   with.

`0007_sign_up.sql` makes one account per email, whatever its case and the spaces around it: a
unique index on `lower(btrim(email))`. It rewrites no email: one saved before it keeps its spelling,
so the older server, which compares emails exactly, still finds its users while both run. The new
server compares every email in that kept form and saves new emails in it. On a database where two
users have emails that differ only in case or spaces, it stops with "Two users have the same email
once spaces and case are left out." and changes nothing. Sort out those accounts by hand (no tool
merges them), then migrate again.

## Health

Two routes at the root of the server, with no sign-in and no body:

- `GET /health`: 200 when the process is up. It asks the database nothing.
- `GET /ready`: 200 when the database answers within 2 seconds and every migration of this code is
  applied. Else 503. A database that is down does not stop the server.

## Settings

The server (env vars):

| Name | What it is |
|---|---|
| `DATABASE_URL` | Required. The Postgres database, 16 or newer. |
| `PORT` | Optional. Default `3000`. |
| `ACE_URL` | The server's own address, as browsers and daemons reach it. Default `http://127.0.0.1:<PORT>`. Only `http` on `127.0.0.1` or `localhost`, with a port: anything else stops the server. |
| `ACE_SECRET_KEY` | Encrypts the authorization values of agent MCP servers. |
| `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY` | GitHub integration. Set all four or none. |
| `ACE_WEB_URL` | The web's own address, for the password link. Default `http://127.0.0.1:5173`. The same rule as `ACE_URL`. See "Emails". |

The web container (env vars):

| Name | What it is |
|---|---|
| `API_URL` | Where the web sends `/api`: the address of the server. Default `http://localhost:3000`. |
| `ALLOWED_HOSTS` | The public host names the web answers on, separated by commas. `localhost` and IP addresses always work. A request for another host gets 403. `compose.yaml` does not set it. |

The session cookie is named `ace_next_session`. It belongs to the host that set it, is `HttpOnly`
and `SameSite=Lax`, and is not the `ace_session` cookie of legacy ACE: the two can sit in one
browser.

## Emails

ACE sends no email. After "Forgot password?", the server writes the link to choose a password to
its log. In the ACE folder, run `docker compose logs app` and open the newest link. The link works
once, for a limited time.

The app log is sensitive: a link in it opens the account. Keep real links out of issue reports,
screenshots and support examples.

`ACE_URL` and `ACE_WEB_URL` must be `http` addresses of this computer (`127.0.0.1` or `localhost`,
with a port). With any other address, HTTPS included, the server does not start and says what to
set. Keep the defaults: `http://127.0.0.1:3000` and `http://127.0.0.1:5173`.

## Run the daemon

The computer daemon starts your own Claude Code for a card. When a human gives a card to a local agent you own
and moves it to `in_progress`, the daemon makes a new folder with the repositories of the card's
project. Claude Code starts in it, in a terminal you can watch and take over, and works on the card
through the ACE tools.

In the web, open **My computers → Connect a computer**, name the computer and select its operating
system. Copy the command and paste it into Terminal on macOS or Linux, or PowerShell on native
Windows. Start it from any folder and keep the window open. The page shows **Connected** when ACE
receives a heartbeat from that computer. Ctrl+C stops the daemon. To reconnect, run the same
command again. The command contains a private computer token shown once. If you lose it, remove
the computer and connect it again. Removing a computer revokes the token and its daemon exits.

The command downloads the daemon from your ACE server. It uses Node.js 24 or newer and a supported
Herdr Core release from your PATH. If either tool is missing or too old, the command installs it
under `~/.ace/runtime` after checking the pinned release checksum. You need a supported OS,
network access to ACE and the release hosts, and the platform's usual download and archive tools.

| Computer | Shell and tools |
| --- | --- |
| macOS, Apple Silicon or Intel | Terminal with `sh`, `curl`, `tar` and `shasum` |
| GNU/Linux, ARM64 or x64, with glibc | Terminal with `sh`, `curl`, `tar`, gzip and `sha256sum` |
| Windows x64 | Windows PowerShell 5.1 or PowerShell 7, with the system `curl.exe` and `tar.exe` |

Connecting does not require a repository, Git or a Claude account. To run cards, install and sign
in to Claude Code. For projects with repositories, Git must be able to clone them using your login.
Planning currently supports Team subscriptions on macOS. Sign in directly to Claude Code on
the selected computer. Planning sends requests directly to Anthropic using the verified account
and ignores personal CLI endpoint preferences. Pro and Max are unavailable until their native
owner and child account reports are qualified. Enterprise also has no qualified pair. Linux
awaits native login qualification. You can save and edit your text while planning is unavailable.
A token, key, alternate provider, proxy or extra CA override in the daemon environment prevents planning.

Before upgrading, finish or stop pending planning work on the old daemon. After updating the server,
stop the old daemon and run Connect again to download the updated `daemon.mjs` and restart it.

To stop new planning claims on an already built Compose installation, set
`ACE_DISABLE_SUBSCRIPTION_PLANNING=1` in the project's `.env`. In that project, run
`unset ACE_DISABLE_SUBSCRIPTION_PLANNING`, then `docker compose up -d --no-deps --no-build app`.
Check `/ready` and confirm a matching daemon receives an empty claim for an eligible test request.
API and MCP connections may briefly disconnect. Already claimed requests can renew, run and finish.
For a window with zero inference, pause submissions and drain existing claims first.
To resume, set the value to 0 or remove the line, clear the shell override and recreate the same
service. A plain restart keeps the old environment. Leave the daemon and Connect running.

Developers working from an ACE checkout can still install backend dependencies and start its
source daemon directly with Node.js, Herdr's `hc` and the computer token:

```sh
ACE_URL=http://localhost:3000 ACE_TOKEN='<computer-token>' npm --prefix /path/to/ace/backend run daemon
```

On a machine with no browser, make the token with a command instead (it needs `DATABASE_URL`):
`npm --prefix backend run token -- <your email> <computer name>`.

The address in the command is the server's own. It comes from the server setting `ACE_URL`
(default `http://127.0.0.1:3000`).

It asks ACE for a run every few seconds and works on one run at a time. For each run it logs a
line like `Run 12 started for card 34 in /Users/you/.ace/runs/5012/12. Watch it with: hc attach
ace-run-12`. A privately installed Herdr uses the executable path shown in the command. Run it to see the agent work. You can type in that terminal. Ctrl+\ leaves it.

When a run completes or is cancelled, the daemon removes its finished terminal. A run that failed,
or that was stopped because a human moved its card, keeps its finished terminal, so you can read
the last screen with `hc read ace-run-12`. Remove it with `hc rm ace-run-12` when you are done.

### The folder of a run

The daemon keeps its files in `~/.ace`:

- `~/.ace/repos/<owner>/<name>`: one clone of each repository, made the first time a run needs it
  and shared by every run on this computer. You can delete it at any time: the next run clones again.
- `~/.ace/runs/<daemon pid>/<run id>`: the folder of one run. It holds one git worktree of each
  repository of the project, in a folder of the repository's name, on the branch `ace/card-<card id>`.
  A project with no repository gives an empty folder.

For each run the daemon fetches each repository. The card's branch starts where an earlier run
pushed it, so a second run on the card updates the same pull requests, or else from the default
branch. The agent commits and pushes that branch, and opens one pull request for each repository it
changed. When the run is over, the daemon removes the run folder: the branch stays on GitHub and in
the clone, and work that was not pushed is lost. When the daemon starts, it removes the run folders
of daemons that are no longer running.

Git uses your own login: whatever `git clone https://github.com/...` uses on this computer. That can
be a credential helper, `gh auth setup-git`, or SSH with this line:

```
git config --global url."git@github.com:".insteadOf https://github.com/
```

The daemon never reads or keeps your login, and git never waits for a password: when git can not get
a repository, the run fails before Claude Code starts, with a comment that names the repository and
gives git's last line.

The daemon runs SSH in batch mode, so it never waits for a key passphrase. If you choose an SSH key
with `core.sshCommand`, put the same command in `GIT_SSH_COMMAND` when you start the daemon: the
daemon uses that variable when it is set.

Each run folder is new, so Claude Code may first ask "Do you trust this folder?". Answer it on the
card or in the terminal. To skip it, trust the parent folder once: run `claude` in `~/.ace/runs`,
answer yes, and quit (checked with Claude Code 2.1.325).

How a run ends:

- Completed: the agent moved the card out of `in_progress` (to `review`).
- Failed: the terminal ended, or the agent stopped without moving the card. The reason and the end
  of the screen become a comment on the card.
- Cancelled: a human took the card from the agent, or deleted it.

When the agent's terminal waits for you (a question, a permission prompt, a dialog at the start such
as "Do you trust this folder?"), the run is not failed. The card in the web shows you, the owner of
the agent, what the terminal asks. Answer there, or in the terminal.

In every case the daemon stops the terminal. Ctrl+C stops the daemon and fails the current run.

When ACE can not be reached (the network is down, the server restarts), the daemon does not end. It
says so once, asks again every 3 seconds, and a run in progress goes on. If you press Ctrl+C while
ACE can not be reached, the run stays "running" in ACE until the daemon starts again.

ACE is not a sandbox. The agent can do what your user and your Claude Code settings allow. The
daemon turns no permission off and adds none. When Claude Code asks a permission question, it
shows in the terminal and waits for you: the daemon logs it once and keeps waiting.

## GitHub App

The GitHub App reads pull requests and deployments. Local runs use the computer's git login.

Make the App on GitHub (Settings, Developer settings, GitHub Apps, New GitHub App):

- Callback URL: the web address plus `/github/callback`, for example
  `http://localhost:5173/github/callback`. Each web address needs its own App.
- Setup URL: the web address plus `/github/setup`, with "Redirect on update" on.
- "Request user authorization (OAuth) during installation" off, and the webhook off.
- Repository permissions: Contents read, Pull requests read, Actions read, Deployments read, Metadata read.
  The card reads workflow results with a request-local token scoped to the repository. When adding
  Actions read to an existing App, each installation account owner must accept the new permission on GitHub.
  Project Results reads deployment objects and their statuses with a repository-scoped Deployments read token.
  An existing installation must also approve that permission to read these results.
  Account permission: Email addresses read, for "Sign in with GitHub" (with none, a new person can
  not sign up with GitHub). No organization permission.
- Where it can be installed: "Any account" for a real deployment. A private App can only be
  installed on the account that owns it, and only members of that account can sign in with it.
- On the App's page, make a client secret and a private key.

Server settings (env vars), all four or none:

| Name | What it is |
|---|---|
| `GITHUB_APP_SLUG` | The App's name in its address, `https://github.com/apps/<slug>`. |
| `GITHUB_APP_CLIENT_ID` | The App's Client ID (it starts with `Iv`), not its App ID. |
| `GITHUB_APP_CLIENT_SECRET` | A client secret of the App. |
| `GITHUB_APP_PRIVATE_KEY` | The App's private key: the whole `.pem` file, with its line breaks. |

With no App, the Integrations page and My GitHub are unavailable. With incomplete settings or an invalid private key, the server refuses to start.

In `.env`, write the key in single quotes over several lines, or in double quotes with `\n` for
each line break:

```
GITHUB_APP_PRIVATE_KEY='-----BEGIN RSA PRIVATE KEY-----
MIIE...
-----END RSA PRIVATE KEY-----'
```

Then:

1. An owner opens Integrations, presses Connect GitHub, signs in on GitHub and picks the installation for this workspace.
2. Link a repository to the project to read its pull requests and deployment results.

## Project results

Members can save a pull request or the latest GitHub Deployment from a repository linked to the project.
The deployment read needs Deployments read on the workspace installation. Results remain available to members
of the project. Discuss opens a private conversation. Creating a ticket requires confirmation.

Work schedules create assigned cards and attempt to start them.
