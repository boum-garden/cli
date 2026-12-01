// The CLI never follows a redirect (src/http.ts).
//
// fetch would repeat the request at the new address. It drops the
// Authorization header when that address is on another origin, but with a 307
// or 308 it re-sends the body: the password on sign-in, the refresh token on
// a token refresh. The API has no reason to redirect, so the CLI reports a
// redirect as an error and sends nothing anywhere else.
//
// A second local server plays "somewhere else". It answers like a successful
// sign-in, so a followed redirect would show up as a command that succeeded.
import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, it } from "node:test";
import { DEVICE, REFRESH_TOKEN, TOKEN, useCli } from "./helpers";

describe("redirects", () => {
  const t = useCli();
  let elsewhere: http.Server;
  let elsewhereUrl: string;
  let reached: string[];

  beforeEach(async () => {
    reached = [];
    elsewhere = http.createServer((req, res) => {
      reached.push(`${req.method} ${req.url}`);
      req.resume();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: { accessToken: "leaked-access", refreshToken: "leaked-refresh" } }));
    });
    await new Promise<void>((resolve) => elsewhere.listen(0, "127.0.0.1", resolve));
    elsewhereUrl = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    elsewhere.closeAllConnections();
    await new Promise<void>((resolve) => elsewhere.close(() => resolve()));
  });

  for (const status of [301, 302, 303, 307, 308]) {
    it(`does not send the sign-in credentials after a ${status} redirect`, async () => {
      t.cli.patchConfig({ accessToken: undefined, refreshToken: undefined });
      const location = `${elsewhereUrl}/v1/auth/signin`;
      t.cli.reply = () => ({ status, headers: { Location: location } });
      const r = await t.cli.run(["auth", "signin", "--email", "gardener@example.com", "--password", "s3cret"]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes(`the API answered ${status} with a redirect to ${elsewhereUrl}. `), r.stderr);
      assert.match(r.stderr, /boum does not follow redirects/);
      assert.equal(t.cli.requests.length, 1);
      assert.deepEqual(reached, []);
      assert.equal(t.cli.readConfig().accessToken, undefined);
    });
  }

  it("does not follow a redirect for a read-only request", async () => {
    t.cli.reply = () => ({ status: 302, headers: { Location: `${elsewhereUrl}/v1/devices/abc` } });
    const r = await t.cli.run(["devices", "get", "abc"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /the API answered 302 with a redirect/);
    assert.equal(r.stdout, "");
    assert.deepEqual(reached, []);
  });

  it("does not repeat a device change after a redirect", async () => {
    t.cli.reply = () => ({ status: 308, headers: { Location: `${elsewhereUrl}/v1/devices/${DEVICE}` } });
    const r = await t.cli.run(["devices", "pump", "off"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /the API answered 308 with a redirect/);
    assert.equal(t.cli.requests.length, 1);
    assert.deepEqual(reached, []);
  });

  it("does not send the refresh token after a redirect during a token refresh", async () => {
    t.cli.reply = (req) =>
      req.path === "/auth/token"
        ? { status: 307, headers: { Location: `${elsewhereUrl}/v1/auth/token` } }
        : { status: 401, body: { message: "Access token expired" } };
    const r = await t.cli.run(["auth", "whoami"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /the API answered 307 with a redirect/);
    assert.deepEqual(reached, []);
    assert.equal(t.cli.readConfig().accessToken, TOKEN);
    assert.equal(t.cli.readConfig().refreshToken, REFRESH_TOKEN);
  });

  it("does not follow a redirect to another path on the same server either", async () => {
    t.cli.reply = (req) =>
      req.path === "/devices/abc" ? { status: 301, headers: { Location: "/v1/devices/moved" } } : { body: { data: {} } };
    const r = await t.cli.run(["devices", "get", "abc"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /the API answered 301 with a redirect to another path on the same server\. /);
    assert.equal(t.cli.requests.length, 1);
  });

  // The target comes from the server and can carry a credential: a token in
  // the query, a signed path, a user and password. Only its scheme and host
  // are shown.
  it("shows only the scheme and host of the target, never its path, query or user", async () => {
    const host = elsewhereUrl.replace("http://", "");
    for (const [location, shown] of [
      [`${elsewhereUrl}/callback?accessToken=SECRET-QUERY#SECRET-FRAGMENT`, elsewhereUrl],
      [`http://user:SECRET-USERINFO@${host}/SECRET-PATH/x`, elsewhereUrl],
      ["/callback?accessToken=SECRET-RELATIVE", "another path on the same server"],
      ["callback/SECRET-RELATIVE-PATH", "another path on the same server"],
    ] as const) {
      t.cli.reply = () => ({ status: 307, headers: { Location: location } });
      const r = await t.cli.run(["devices", "get", "abc"]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes(`the API answered 307 with a redirect to ${shown}. `), r.stderr);
      assert.ok(!(r.stdout + r.stderr).includes("SECRET"), `output must not contain the target of '${location}'`);
    }
    assert.deepEqual(reached, []);
  });

  it("reports a redirect whose target is missing or unusable without naming one", async () => {
    for (const headers of [undefined, { Location: "http://[" }, { Location: "data:text/plain,SECRET-DATA" }]) {
      t.cli.reply = () => ({ status: 307, headers });
      const r = await t.cli.run(["devices", "get", "abc"]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes("the API answered 307 with a redirect. boum does not follow redirects"), r.stderr);
      assert.ok(!r.stderr.includes("SECRET"), r.stderr);
    }
  });

  it("never prints a token or password when it reports a redirect", async () => {
    t.cli.reply = () => ({ status: 307, headers: { Location: `${elsewhereUrl}/v1/auth/signin` } });
    const r = await t.cli.run(["auth", "signin", "--email", "gardener@example.com", "--password", "s3cret"]);
    for (const secret of ["s3cret", TOKEN, REFRESH_TOKEN]) {
      assert.ok(!(r.stdout + r.stderr).includes(secret), `output must not contain '${secret}'`);
    }
  });

  it("still treats other statuses as before", async () => {
    t.cli.reply = () => ({ status: 304 });
    const r = await t.cli.run(["devices", "get", "abc"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /304/);
    assert.doesNotMatch(r.stderr, /redirect/);
  });
});
