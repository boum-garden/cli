# AGENTS.md — Boum CLI

`boum` is a command-line client for the Boum IoT REST API: sign in, manage
devices (pump, refill schedule, tuning), read telemetry and device logs. It is a
thin wrapper in which every command maps to one HTTP call. The API lives in the
separate `boum-garden/iot` repository, which you usually cannot see from here.

This file is for anyone changing the repository, human or AI.

## Commands

- `npm ci`: install. There is one runtime dependency, `commander`.
- `npm run build`: compile `src/` to `dist/` with `tsc`.
- `npm test`: type-check `src/` and `test/`, then run the suite (about 5
  seconds). Run it after every change. CI runs it on Node 18, 20, 22 and 24.
  The exit code is the verdict. Piped output is long: the totals are in the
  last lines, and a failed test is marked `not ok` (Node 22 and older) or `✖`
  (Node 24).
- `node dist/index.js <args>`: run the local build. An installed `boum` is a
  separate checkout and is not affected. This uses the real config, its tokens
  and the real API; see "Working against the real API" before running it.

There is no linter or formatter. Match the surrounding style: 2 spaces, double
quotes, semicolons, trailing commas.

## Layout

| Path | What it holds |
|------|---------------|
| `src/index.ts` | Program setup, the global `--env`, error output and exit codes |
| `src/http.ts` | `apiRequest`: base URL, token header, one refresh after a 401, `{ data }` unwrapping |
| `src/config.ts` | The config file (`$XDG_CONFIG_HOME/boum/config.json`, mode 600) and the environments |
| `src/prompt.ts` | All reading from stdin |
| `src/input.ts` | `given()`: refuses a value that is given but empty |
| `src/output.ts` | Tables, JSON, colours |
| `src/commands/*.ts` | One file per command group: `auth`, `devices`, `data`, `config` |
| `test/*.test.ts` | Tests, one file per area. Time arguments of every command are in `time.test.ts` |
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
- `timeStart` / `timeEnd`, on both `/data` and `/log`:
  - An absolute time needs a UTC offset: `2026-12-01T08:50:00Z`. Without the
    `Z` the API answers 500.
  - A bare date (`2026-12-01`) is midnight UTC.
  - Relative offsets are `-<n>` plus `s`, `m`, `h`, `d`, `w` or `y`. Months are
    `mo`, not `M`.
  - No parameters means the last 24 hours.
- A bad `timeStart` or `timeEnd` comes back as a generic 500 with no detail,
  so the CLI has to validate input before sending.
- `GET /devices/:id/log` returns everything in the window at once, oldest
  first. Large windows fail with a 502 (seen at about 180 days for one device).
- From the CLI code and the backend source, not checked live (no changing
  request was sent while this was written):
  - A change to a device's state or settings (`update`, `cmd`, `pump`,
    `refill`, `tune`) is `PATCH /devices/:id` with
    `{ "state": { "desired": { ... } } }`.
  - Claims use their own endpoints and send no body. `claim` is
    `PUT /devices/:id/claim`, or `PUT /devices/:id/claim/:userId` for another
    user. `unclaim` is `DELETE /devices/:id/claim`.
  - The API answers 401 both for an expired token and for a device the user
    may not access.
  - Log levels are `info`, `warning`, `error` and `debug`, in lower case. The
    API enforces them when a log is written.
  - Log types are not restricted. `--type` therefore cannot be checked against
    a list, and an unknown type correctly prints `(empty)`.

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
   argument, and send nothing. An empty value is bad input: it is usually an
   unset shell variable, and it must not make a command fall back to a
   default. Pass every option and argument through `given()` from
   `src/input.ts`, and test for `!== undefined`, never for truthiness.
4. **Time arguments go through `normalizeStartTime` / `normalizeEndTime`** in
   `src/commands/data.ts`. Do not format times anywhere else, and do not read
   user input with `new Date(text)`: it repairs an impossible date silently
   (`2026-02-30` becomes 2 March) and reads a bare `7` as July 2001.
   `data get <a> <b>` tells `<FROM> <TO>` from `<deviceId> <FROM>` with
   `looksLikeTime`, which is loose on purpose: a misspelled date has to reach
   the normalizer and be refused there, not be sent as a device id. It must
   say yes to everything the normalizer accepts, padded with whitespace or
   not; a test in `time.test.ts` holds the two together.
5. **Stdin is read only through `prompt()`.** A second reader on the same
   stream loses input and can make the process exit 0 without doing its work.
6. **A failed command exits non-zero.** Throw an `Error` from the command's
   action: `main()` in `src/index.ts` prints `error: <message>` to stderr and
   exits 1. Exit code 2 is used only for an invalid `--env` or `config set`
   value. Word a new message like
   `unknown --level 'warn'. Allowed: info, warning, error, debug`: the
   argument, the value received in quotes, then what is allowed. Older
   messages vary; do not rewrite them in passing.
7. **Docs change with the code.** Each command is listed in `README.md` and in
   `API.md`, both in its section and in the reference table. `API.md`
   describes the raw API, so mention CLI-only behaviour there only where the
   CLI differs from the API, as with the log filters. Commands that print data
   from the API have `--json`.
8. **`-e` is the global `--env`** and is recognised anywhere on the command
   line. Do not reuse a global short flag in a subcommand.
9. **No new dependencies** without asking first.
10. **The version is in two places**, `package.json` and `src/index.ts`. Change
    both; a test compares them.
11. **The HTTP client never follows a redirect.** `doFetch` in `src/http.ts`
    asks for `redirect: "manual"` and reports a 3xx as an error. `fetch` would
    otherwise repeat the request at the new address, including its body: the
    password on sign-in, the refresh token on a token refresh. The error names
    only the scheme and host of the target. Its path, query and user part come
    from the server and can carry a credential, so they are never printed.

## Tests

- A change in behaviour comes with a test. For a bug, write the failing test
  first.
- Tests run the real CLI through `TestCli` in `test/helpers.ts`:
  `t.cli.run([...args], { stdin })`, then assert on `t.cli.requests`, the
  output and the exit code. `t.cli.reply` sets the mock API's answer.
- Tests never contact the real API or read a real config.
  `test/block-external-network.ts` blocks every request that is not addressed
  to the mock and never lets a request follow a redirect. Do not weaken it;
  `test/network-guard.test.ts` checks it.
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
- `node dist/index.js` and an installed `boum` both read the real config and
  call the real API. To try a command without either, give it an empty home:
  `HOME=<empty dir> XDG_CONFIG_HOME=<empty dir> node dist/index.js <args>`.
  It then starts signed out: a command that needs a token stops with "Not
  signed in" before sending anything, while help text and input checks still
  run. Do not run `auth signin` this way; it would send the credentials to the
  real API.
- For anything that needs an answer from the API, write a test with `TestCli`.

## Git

- Branch from `main` before changing files: `feature/<topic>`, `fix/<topic>`,
  `test/<topic>` or `chore/<topic>`. One logical change per commit.
- Commit and push only when asked.
- Commit subject: lower case, imperative, no prefix. The body says what was
  wrong or missing and what changes for the user.
- Changes reach `main` through a pull request, and CI has to be green.

## Known gaps

Remove an item in the same change that fixes it. Add one when you find a
problem you are not fixing.

- An end before the start is sent as given and comes back as a 500.
- Requests have no timeout.
- `install.sh` installs from `main`; there are no tagged releases.
