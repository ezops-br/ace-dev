# Contributing to ACE

Start with an issue that describes the user action, expected result, actual result and
ACE version. Use synthetic data. Send security concerns through the private reporting
process in [SECURITY.md](SECURITY.md).

For code changes, discuss the proposal with the maintainers before sending a patch.
Maintainers must confirm the contribution terms and the contributor's authority to
grant the necessary rights before merging outside code.

## Check a change

Use a disposable environment with Node.js 24 or newer, Docker Compose and curl. Follow
the [first card](README.md#your-first-card) for an end-to-end check. Keep your normal
installation, credentials and project files separate.

1. Run `npm --prefix backend ci` and `npm --prefix frontend ci`.
2. Run the type checks with `npm --prefix backend run typecheck` and
   `npm --prefix frontend run typecheck`.
3. Follow the database setup in [.github/workflows/ci.yml](.github/workflows/ci.yml).
   Use a dedicated, migrated PostgreSQL 16 database for `ACE_TEST_DATABASE_URL` and
   set `ACE_TEST_EDITION=public`. Run `npm --prefix backend test`. Check the skip count.
4. Run `npm --prefix frontend test`, `npm --prefix frontend run build` and
   `npm --prefix backend run build:daemon`.
5. For distribution changes, run `node --test launcher/launcher.test.mjs` on the
   committed revision. It packages HEAD and simulates Docker. Also test the resulting
   archive on an isolated computer with real Docker.

Report the exact revision, platform, tests run and any gaps. Never include logs
containing the initial password, reset links or agent credentials.
