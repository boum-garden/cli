# AGENTS.md — Boum CLI

`boum` is a command-line client for the Boum IoT REST API: sign in, manage
devices (pump, refill schedule, tuning), read telemetry and device logs. It is a
thin wrapper in which every command maps to one HTTP call. The API lives in the
separate `boum-garden/iot` repository, which you usually cannot see from here.

## Commands

- `npm ci`: install. There is one runtime dependency, `commander`.
- `npm run build`: compile `src/` to `dist/` with `tsc`.
- `npm test`: type-check `src/` and `test/`, then run the suite (about 5
  seconds). Run it after every change. CI runs it on Node 18, 20, 22 and 24.
- `node dist/index.js <args>`: run the local build. An installed `boum` is a
  separate checkout and is not affected.

There is no linter or formatter. Match the surrounding style: 2 spaces, double
quotes, semicolons, trailing commas.

## Layout

| Path | What it holds |
|------|---------------|
| `src/index.ts` | Program setup, the global `--env`, error output and exit codes |
| `src/http.ts` | `apiRequest`: base URL, token header, one refresh after a 401, `{ data }` unwrapping |
| `src/config.ts` | The config file (`$XDG_CONFIG_HOME/boum/config.json`, mode 600) and the environments |
| `src/prompt.ts` | All reading from stdin |
| `src/output.ts` | Tables, JSON, colours |
| `src/commands/*.ts` | One file per command group: `auth`, `devices`, `data`, `config` |
| `test/*.test.ts` | Tests, one file per area |
| `test/helpers.ts` | `TestCli`: runs the real CLI against a mock API with a throwaway config |
| `README.md`, `API.md` | User docs: the command list, and the `curl` equivalent of every command |

## How the API behaves

Checked against the live service on 2026-12-01 unless marked otherwise. The
backend source is the authority; if it and this section disagree, say so.

- Base URLs per environment are in `src/config.ts`. `baseUrlOverride` in the
  config wins over the environment.
- The access token goes into `Authorization` raw, without `Bearer`.
- A success is `{ "data": ..., "message": ... }`. An error is a non-2xx status
  with `{ "message": ... }`.
- Every device change is `PATCH /devices/:id` with
  `{ "state": { "desired": { ... } } }`.
- `timeStart` / `timeEnd`, on both `/data` and `/log`:
  - An absolute time needs a UTC offset: `2026-12-01T08:50:00Z`. Without the
    `Z` the API answers 500.
  - A bare date (`2026-12-01`) is midnight UTC.
  - Relative offsets are `-<n>` plus `s`, `m`, `h`, `d`, `w` or `y`. Months are
    `mo`, not `M`.
  - No parameters means the last 24 hours.
- Any bad value comes back as the same generic 500, so the CLI has to validate
  input before sending.
- `GET /devices/:id/log` returns everything in the window at once, oldest
  first. Large windows fail with a 502 (seen at about 180 days for one device).
- From the backend source, not checked live: the API answers 401 both for an
  expired token and for a device the user may not access.

## Rules

These are what a reviewer should check.

1. **Physical actions ask first.** A command that makes a device do something
   (`pump on`, `cmd restartDevice`, `cmd resetWiFiCredentials`) or removes
   access (`unclaim`) asks for confirmation and accepts `-y` / `--yes`. When
   declined or unanswered it sends nothing and exits non-zero. Device commands
   stay on the allow list in `src/commands/devices.ts`.
2. **Secrets are never printed.** No token or password on stdout or stderr,
   including in error messages. The documented exceptions are
   `config show --raw`, `config get <token key>`, `auth signin --json` and
   `auth refresh --json`.
3. **Validate before sending.** Refuse bad input with a message that names the
   argument, and send nothing.
4. **Time arguments go through `normalizeStartTime` / `normalizeEndTime`** in
   `src/commands/data.ts`. Do not format times anywhere else.
5. **Stdin is read only through `prompt()`.** A second reader on the same
   stream loses input and can make the process exit 0 without doing its work.
6. **A failed command exits non-zero.** 2 is used for an invalid `--env` or
   `config set` value, 1 for everything else.
7. **Docs change with the code.** Each command is listed in `README.md` and in
   `API.md`, both in its section and in the reference table. Commands that
   print data have `--json`.
8. **`-e` is the global `--env`** and is recognised anywhere on the command
   line. Do not reuse a global short flag in a subcommand.
9. **No new dependencies** without asking first.
10. **The version is in two places**, `package.json` and `src/index.ts`. Change
    both; a test compares them.

## Tests

- A change in behaviour comes with a test. For a bug, write the failing test
  first.
- Tests run the real CLI through `TestCli` in `test/helpers.ts`:
  `t.cli.run([...args], { stdin })`, then assert on `t.cli.requests`, the
  output and the exit code. `t.cli.reply` sets the mock API's answer.
- Tests never contact the real API or read a real config.
  `test/block-external-network.ts` blocks every request that is not addressed
  to the mock. Do not weaken it.
- For every refused input, assert that nothing was sent
  (`t.cli.requests.length === 0`).
- Do not write a test that pins behaviour you believe is wrong. Report it, or
  mark the test `todo` with the reason.
- Terminal-only behaviour (hidden password typing, Ctrl+C, Ctrl+D) is not
  covered by the suite. Check it by hand when `src/prompt.ts` changes.

## Working against the real API

- Never run a changing command (`pump`, `cmd`, `update`, `refill`, `tune`,
  `claim`, `unclaim`) against a real account. These act on real devices that
  water real plants.
- Read-only calls to the real API need the user's go-ahead each time. Do not
  pass `--env` in such runs; it is saved to the user's config.
- Do not read or print the tokens in the stored config.

## Git

- Branch from `main`: `feature/<topic>`, `fix/<topic>`, `test/<topic>` or
  `chore/<topic>`. One logical change per commit.
- Commit and push only when asked.

## Known gaps

- `devices logs --level` is not checked against the allowed levels (`info`,
  `warning`, `error`, `debug`), so a typo prints `(empty)`.
- A bare number as a time (`--from 7`) is read as a date in 2001.
- An end before the start is sent as given and comes back as a 500.
- Requests have no timeout.
- `install.sh` installs from `main`; there are no tagged releases.
