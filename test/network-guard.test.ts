// The suite promises that a test can never send anything to a server other
// than its own mock. These tests check the guard that keeps the promise
// (test/block-external-network.ts). A second local server plays "somewhere
// else"; it must never receive a request.
import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, it } from "node:test";
import { useCli } from "./helpers";

describe("network guard", () => {
  const t = useCli();
  let elsewhere: http.Server;
  let elsewhereUrl: string;
  let reached: string[];

  beforeEach(async () => {
    reached = [];
    elsewhere = http.createServer((req, res) => {
      reached.push(`${req.method} ${req.url}`);
      req.resume();
      // Answer like a sign-in would, so a followed redirect shows up as a
      // successful command and not only as an entry in `reached`.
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

  it("blocks a request addressed to another server", async () => {
    t.cli.patchConfig({ baseUrlOverride: `${elsewhereUrl}/v1` });
    const r = await t.cli.run(["devices", "get", "abc"]);
    assert.equal(r.code, 1);
    assert.ok(r.stderr.includes(`blocked request to ${elsewhereUrl}/v1/devices/abc`), r.stderr);
    assert.deepEqual(reached, []);
  });

  // fetch follows redirects without passing through the guard again, and a
  // 307 or 308 re-sends the request body. The guard therefore refuses them.
  for (const status of [301, 302, 303, 307, 308]) {
    it(`does not follow a ${status} redirect from the mock to another server`, async () => {
      t.cli.patchConfig({ accessToken: undefined, refreshToken: undefined });
      t.cli.reply = () => ({ status, headers: { Location: `${elsewhereUrl}/v1/auth/signin` } });
      const r = await t.cli.run(["auth", "signin", "--email", "gardener@example.com", "--password", "s3cret"]);
      assert.equal(r.code, 1);
      assert.equal(t.cli.requests.length, 1);
      assert.deepEqual(reached, []);
      assert.equal(t.cli.readConfig().accessToken, undefined);
    });
  }

  it("does not follow a redirect for a read-only request either", async () => {
    t.cli.reply = () => ({ status: 302, headers: { Location: `${elsewhereUrl}/v1/devices/abc` } });
    const r = await t.cli.run(["devices", "get", "abc"]);
    assert.equal(r.code, 1);
    assert.equal(r.stdout, "");
    assert.deepEqual(reached, []);
  });
});
