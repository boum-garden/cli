// The suite promises that a test can never send anything to a server other
// than its own mock. These tests check the guard that keeps the promise
// (test/block-external-network.ts). A second local server plays "somewhere
// else"; it must never receive a request.
//
// The CLI refuses redirects by itself (see redirects.test.ts). The guard is
// the second line of defence, so it is tested here with plain `fetch` calls
// that do not go through the CLI's client.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, it } from "node:test";
import { promisify } from "node:util";
import { NETWORK_GUARD, useCli } from "./helpers";

const run = promisify(execFile);

/** Call `fetch(url, { redirect })` in a fresh process that has the guard loaded. */
async function fetchThroughGuard(url: string, allowedOrigin: string, redirect?: string): Promise<string> {
  const init = redirect === undefined ? "undefined" : JSON.stringify({ redirect });
  const script =
    `fetch(process.argv[1], ${init}).then(` +
    `(r) => console.log("resolved " + r.status), ` +
    `(e) => console.log("rejected: " + e.message));`;
  const { stdout } = await run(process.execPath, ["--require", NETWORK_GUARD, "-e", script, url], {
    env: { PATH: process.env.PATH ?? "", BOUM_TEST_ALLOWED_ORIGIN: allowedOrigin },
  });
  return stdout.trim();
}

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
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((resolve) => elsewhere.listen(0, "127.0.0.1", resolve));
    elsewhereUrl = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    elsewhere.closeAllConnections();
    await new Promise<void>((resolve) => elsewhere.close(() => resolve()));
  });

  it("blocks a CLI request addressed to another server", async () => {
    t.cli.patchConfig({ baseUrlOverride: `${elsewhereUrl}/v1` });
    const r = await t.cli.run(["devices", "get", "abc"]);
    assert.equal(r.code, 1);
    assert.ok(r.stderr.includes(`blocked request to ${elsewhereUrl}/v1/devices/abc`), r.stderr);
    assert.deepEqual(reached, []);
  });

  it("blocks a plain fetch addressed to another server", async () => {
    const out = await fetchThroughGuard(`${elsewhereUrl}/x`, t.cli.origin);
    assert.match(out, /^rejected: test guard: blocked request to /);
    assert.deepEqual(reached, []);
  });

  it("lets a plain fetch reach the mock", async () => {
    const out = await fetchThroughGuard(`${t.cli.origin}/v1/ping`, t.cli.origin);
    assert.equal(out, "resolved 200");
    assert.equal(t.cli.requests.length, 1);
  });

  // fetch follows redirects without passing through the guard again, and a
  // 307 or 308 re-sends the request body. The guard therefore never lets a
  // request follow one, whatever the caller asked for.
  for (const redirect of [undefined, "follow", "error"]) {
    it(`does not follow a redirect from the mock when the caller asks for redirect: ${redirect ?? "(default)"}`, async () => {
      t.cli.reply = () => ({ status: 307, headers: { Location: `${elsewhereUrl}/x` } });
      const out = await fetchThroughGuard(`${t.cli.origin}/v1/ping`, t.cli.origin, redirect);
      assert.match(out, /^rejected: /);
      assert.equal(t.cli.requests.length, 1);
      assert.deepEqual(reached, []);
    });
  }

  it("passes on redirect: manual, which follows nothing and returns the 3xx answer", async () => {
    t.cli.reply = () => ({ status: 307, headers: { Location: `${elsewhereUrl}/x` } });
    const out = await fetchThroughGuard(`${t.cli.origin}/v1/ping`, t.cli.origin, "manual");
    assert.equal(out, "resolved 307");
    assert.deepEqual(reached, []);
  });
});
