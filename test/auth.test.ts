// Signing in, the token on every request, the automatic refresh after a 401,
// and what happens to stored tokens.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEVICE, REFRESH_TOKEN, TOKEN, type ApiRequest, useCli } from "./helpers";

describe("authenticated requests", () => {
  const t = useCli();

  it("sends the access token raw, without a Bearer prefix", async () => {
    await t.cli.run(["devices", "get"]);
    assert.equal(t.cli.only.auth, TOKEN);
  });

  it("refuses to call the API when not signed in", async () => {
    t.cli.patchConfig({ accessToken: undefined, refreshToken: undefined });
    const r = await t.cli.run(["devices", "get"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /Not signed in/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("prints the API's error and exits non-zero", async () => {
    t.cli.reply = () => ({ status: 500, body: { message: "Error occurred while getting device data" } });
    const r = await t.cli.run(["devices", "get"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /500/);
    assert.match(r.stderr, /Error occurred while getting device data/);
    assert.equal(r.stdout, "");
  });

  it("never prints the token when a request fails", async () => {
    t.cli.reply = () => ({ status: 403, body: { message: "forbidden" } });
    const r = await t.cli.run(["devices", "get"]);
    assert.equal(r.code, 1);
    assert.ok(!(r.stdout + r.stderr).includes(TOKEN));
    assert.ok(!(r.stdout + r.stderr).includes(REFRESH_TOKEN));
  });
});

describe("automatic token refresh", () => {
  const t = useCli();

  /** Reject the old token, hand out new ones on refresh, accept everything else. */
  function expireOldToken(newTokens: Record<string, string>): (req: ApiRequest) => { status?: number; body?: unknown } {
    return (req) => {
      if (req.path === "/auth/token") return { body: { data: newTokens } };
      if (req.auth === TOKEN) return { status: 401, body: { message: "Access token expired" } };
      return { body: { data: { id: "user-1" } } };
    };
  }

  it("refreshes after a 401, retries with the new token and stores it", async () => {
    t.cli.reply = expireOldToken({ accessToken: "new-access", refreshToken: "new-refresh" });
    const r = await t.cli.run(["auth", "whoami"]);
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.stdout), { id: "user-1" });

    const [first, refresh, retry] = t.cli.requests;
    assert.equal(t.cli.requests.length, 3);
    assert.deepEqual([first?.method, first?.path, first?.auth], ["GET", "/users", TOKEN]);
    assert.deepEqual([refresh?.method, refresh?.path, refresh?.auth], ["POST", "/auth/token", undefined]);
    assert.deepEqual(refresh?.body, { refreshToken: REFRESH_TOKEN });
    assert.deepEqual([retry?.method, retry?.path, retry?.auth], ["GET", "/users", "new-access"]);

    assert.equal(t.cli.readConfig().accessToken, "new-access");
    assert.equal(t.cli.readConfig().refreshToken, "new-refresh");
  });

  it("keeps the old refresh token when the API does not send a new one", async () => {
    t.cli.reply = expireOldToken({ accessToken: "new-access" });
    const r = await t.cli.run(["auth", "whoami"]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.readConfig().accessToken, "new-access");
    assert.equal(t.cli.readConfig().refreshToken, REFRESH_TOKEN);
  });

  it("repeats a change with the same body after refreshing", async () => {
    t.cli.reply = expireOldToken({ accessToken: "new-access" });
    const r = await t.cli.run(["devices", "pump", "off"]);
    assert.equal(r.code, 0);
    const [first, , retry] = t.cli.requests;
    assert.equal(retry?.method, "PATCH");
    assert.equal(retry?.path, `/devices/${DEVICE}`);
    assert.deepEqual(retry?.body, first?.body);
  });

  it("gives up after one refresh if the API still answers 401", async () => {
    t.cli.reply = (req) =>
      req.path === "/auth/token"
        ? { body: { data: { accessToken: "new-access" } } }
        : { status: 401, body: { message: "Access token invalid" } };
    const r = await t.cli.run(["auth", "whoami"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /401/);
    assert.equal(t.cli.requests.length, 3);
  });

  it("fails without retrying when there is no refresh token", async () => {
    t.cli.patchConfig({ refreshToken: undefined });
    t.cli.reply = () => ({ status: 401, body: { message: "Access token expired" } });
    const r = await t.cli.run(["auth", "whoami"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /401/);
    assert.equal(t.cli.requests.length, 1);
  });

  it("fails and keeps the stored tokens when the refresh itself is rejected", async () => {
    t.cli.reply = (req) =>
      req.path === "/auth/token"
        ? { status: 403, body: { message: "Refresh token revoked" } }
        : { status: 401, body: { message: "Access token expired" } };
    const r = await t.cli.run(["auth", "whoami"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /403/);
    assert.equal(t.cli.requests.length, 2);
    assert.equal(t.cli.readConfig().accessToken, TOKEN);
    assert.equal(t.cli.readConfig().refreshToken, REFRESH_TOKEN);
  });
});

describe("auth signin", () => {
  const t = useCli();
  const signedOut = (): void => t.cli.patchConfig({ accessToken: undefined, refreshToken: undefined });
  const tokens = { accessToken: "fresh-access", refreshToken: "fresh-refresh" };

  it("posts the credentials without a token and stores what comes back", async () => {
    signedOut();
    t.cli.reply = () => ({ body: { data: tokens } });
    const r = await t.cli.run(["auth", "signin", "--email", "gardener@example.com", "--password", "s3cret"]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.only.method, "POST");
    assert.equal(t.cli.only.path, "/auth/signin");
    assert.equal(t.cli.only.auth, undefined);
    assert.deepEqual(t.cli.only.body, { email: "gardener@example.com", password: "s3cret" });

    const config = t.cli.readConfig();
    assert.equal(config.accessToken, "fresh-access");
    assert.equal(config.refreshToken, "fresh-refresh");
    assert.equal(config.email, "gardener@example.com");
  });

  it("does not print the tokens or the password", async () => {
    signedOut();
    t.cli.reply = () => ({ body: { data: tokens } });
    const r = await t.cli.run(["auth", "signin", "--email", "gardener@example.com", "--password", "s3cret"]);
    const output = r.stdout + r.stderr;
    assert.match(r.stderr, /signed in as gardener@example\.com/);
    for (const secret of ["fresh-access", "fresh-refresh", "s3cret"]) {
      assert.ok(!output.includes(secret), `output must not contain '${secret}'`);
    }
  });

  it("reads the password from the prompt without echoing it", async () => {
    signedOut();
    t.cli.reply = () => ({ body: { data: tokens } });
    const r = await t.cli.run(["auth", "signin", "--email", "gardener@example.com"], { stdin: "typed-secret\n" });
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.body, { email: "gardener@example.com", password: "typed-secret" });
    assert.match(r.stderr, /Password: /);
    assert.ok(!(r.stdout + r.stderr).includes("typed-secret"));
  });

  it("fails and stores nothing when the response has no tokens", async () => {
    signedOut();
    t.cli.reply = () => ({ body: { data: { accessToken: "only-access" } } });
    const r = await t.cli.run(["auth", "signin", "--email", "gardener@example.com", "--password", "s3cret"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /Sign-in response missing tokens/);
    assert.equal(t.cli.readConfig().accessToken, undefined);
  });

  // `-e` belongs to the global `--env` option, which is recognised anywhere on
  // the command line. signin therefore offers --email only.
  it("does not offer -e for the email, which would clash with --env", async () => {
    const r = await t.cli.run(["auth", "signin", "--help"]);
    assert.match(r.stdout, /^\s+--email <email>/m);
    assert.doesNotMatch(r.stdout, /-e, --email/);
  });

  it("reads -e as the environment even after signin", async () => {
    signedOut();
    t.cli.reply = () => ({ body: { data: tokens } });
    const r = await t.cli.run(["auth", "signin", "-e", "dev", "--email", "gardener@example.com", "--password", "s3cret"]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.readConfig().env, "dev");
    assert.deepEqual(t.cli.only.body, { email: "gardener@example.com", password: "s3cret" });
  });

  it("accepts -p as the short form of --password", async () => {
    signedOut();
    t.cli.reply = () => ({ body: { data: tokens } });
    const r = await t.cli.run(["auth", "signin", "--email", "gardener@example.com", "-p", "s3cret"]);
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.body, { email: "gardener@example.com", password: "s3cret" });
  });

  it("reads a piped password that has no trailing newline", async () => {
    signedOut();
    t.cli.reply = () => ({ body: { data: tokens } });
    const r = await t.cli.run(["auth", "signin", "--email", "gardener@example.com"], { stdin: "typed-secret" });
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.body, { email: "gardener@example.com", password: "typed-secret" });
  });

  for (const [missing, args] of [
    ["password", ["auth", "signin", "--email", "gardener@example.com"]],
    ["email", ["auth", "signin", "--password", "s3cret"]],
  ] as const) {
    it(`fails without signing in when the ${missing} prompt gets no answer`, async () => {
      signedOut();
      const r = await t.cli.run([...args]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /no answer/);
      assert.equal(t.cli.requests.length, 0);
      assert.equal(t.cli.readConfig().accessToken, undefined);
    });
  }

  it("fails and stores nothing when the credentials are rejected", async () => {
    signedOut();
    t.cli.reply = () => ({ status: 401, body: { message: "Invalid credentials" } });
    const r = await t.cli.run(["auth", "signin", "--email", "gardener@example.com", "--password", "wrong"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /401/);
    assert.match(r.stderr, /Invalid credentials/);
    assert.equal(t.cli.requests.length, 1);
    assert.equal(t.cli.readConfig().accessToken, undefined);
  });
});

// `auth signin` without flags asks two questions in a row. On piped input both
// answers come from one shared line reader, so neither prompt can lose input
// to the other or miss that the input has already ended.
describe("auth signin with piped input", () => {
  const t = useCli();
  const EMAIL = "gardener@example.com";
  const signedOut = (extra: Record<string, unknown> = {}): void => {
    t.cli.patchConfig({ accessToken: undefined, refreshToken: undefined, ...extra });
    t.cli.reply = () => ({ body: { data: { accessToken: "fresh-access", refreshToken: "fresh-refresh" } } });
  };

  // Found in review: when the input ended while the email was being read, the
  // password prompt waited for an end that had already happened, and the
  // command exited 0 without signing in.
  for (const [label, stdin] of [
    ["the email has no trailing newline", EMAIL],
    ["the email ends in a newline", `${EMAIL}\n`],
    ["nothing is piped", ""],
    ["only an empty line is piped", "\n"],
  ] as const) {
    it(`fails without signing in when the input ends before the password: ${label}`, async () => {
      signedOut();
      const r = await t.cli.run(["auth", "signin"], { stdin });
      assert.equal(r.code, 1);
      assert.match(r.stderr, /no answer/);
      assert.equal(t.cli.requests.length, 0);
      assert.equal(t.cli.readConfig().accessToken, undefined);
    });
  }

  for (const [label, stdin] of [
    ["both lines end in a newline", `${EMAIL}\ns3cret\n`],
    ["the password has no trailing newline", `${EMAIL}\ns3cret`],
    ["Windows line endings", `${EMAIL}\r\ns3cret\r\n`],
  ] as const) {
    it(`signs in with email and password piped together: ${label}`, async () => {
      signedOut();
      const r = await t.cli.run(["auth", "signin"], { stdin });
      assert.equal(r.code, 0);
      assert.deepEqual(t.cli.only.body, { email: EMAIL, password: "s3cret" });
      assert.equal(t.cli.readConfig().accessToken, "fresh-access");
      assert.ok(!(r.stdout + r.stderr).includes("s3cret"));
    });
  }

  it("uses the stored email when its line is left empty", async () => {
    signedOut({ email: EMAIL });
    const r = await t.cli.run(["auth", "signin"], { stdin: "\ns3cret\n" });
    assert.equal(r.code, 0);
    assert.match(r.stderr, new RegExp(`Email \\[${EMAIL.replace(".", "\\.")}\\]: `));
    assert.deepEqual(t.cli.only.body, { email: EMAIL, password: "s3cret" });
  });

  it("with a stored email, still fails when the password is missing", async () => {
    signedOut({ email: EMAIL });
    const r = await t.cli.run(["auth", "signin"], { stdin: "\n" });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /no answer/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("exits after signing in even if stdin stays open", async () => {
    signedOut();
    const r = await t.cli.run(["auth", "signin"], { stdin: `${EMAIL}\ns3cret\n`, keepStdinOpen: true });
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.body, { email: EMAIL, password: "s3cret" });
  });
});

describe("auth refresh and logout", () => {
  const t = useCli();

  it("auth refresh exchanges the refresh token and stores the new access token", async () => {
    t.cli.reply = () => ({ body: { data: { accessToken: "new-access" } } });
    const r = await t.cli.run(["auth", "refresh"]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.only.method, "POST");
    assert.equal(t.cli.only.path, "/auth/token");
    assert.deepEqual(t.cli.only.body, { refreshToken: REFRESH_TOKEN });
    assert.equal(t.cli.readConfig().accessToken, "new-access");
    assert.equal(t.cli.readConfig().refreshToken, REFRESH_TOKEN);
    assert.ok(!(r.stdout + r.stderr).includes("new-access"));
  });

  it("auth refresh fails without a stored refresh token", async () => {
    t.cli.patchConfig({ refreshToken: undefined });
    const r = await t.cli.run(["auth", "refresh"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /No refresh token stored/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("auth logout removes tokens and email, keeps the rest, and stays offline", async () => {
    t.cli.patchConfig({ email: "gardener@example.com" });
    const r = await t.cli.run(["auth", "logout"]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.requests.length, 0);
    assert.deepEqual(t.cli.readConfig(), { env: "prod", baseUrlOverride: t.cli.baseUrl, defaultDeviceId: DEVICE });
  });
});
