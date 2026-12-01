// The local config file: where it lives, who may read it, what `config`
// prints, and which API each environment points at.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { DEVICE, REFRESH_TOKEN, TOKEN, useCli } from "./helpers";

describe("config file", () => {
  const t = useCli();

  it("lives in $XDG_CONFIG_HOME/boum/config.json", async () => {
    const r = await t.cli.run(["config", "path"]);
    assert.equal(r.stdout.trim(), t.cli.configPath);
  });

  it("falls back to ~/.config/boum/config.json", async () => {
    const r = await t.cli.run(["config", "path"], { env: { XDG_CONFIG_HOME: "" } });
    assert.equal(r.stdout.trim(), path.join(t.cli.home, ".config", "boum", "config.json"));
  });

  it("is created readable by the owner only", { skip: process.platform === "win32" }, async () => {
    fs.rmSync(path.dirname(t.cli.configPath), { recursive: true });
    const r = await t.cli.run(["config", "set", "defaultDeviceId", DEVICE]);
    assert.equal(r.code, 0);
    assert.equal(fs.statSync(t.cli.configPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(t.cli.configPath)).mode & 0o777, 0o700);
  });

  it("starts from the prod environment when there is no file yet", async () => {
    fs.rmSync(path.dirname(t.cli.configPath), { recursive: true });
    await t.cli.run(["config", "set", "defaultDeviceId", DEVICE]);
    assert.deepEqual(t.cli.readConfig(), { env: "prod", defaultDeviceId: DEVICE });
  });

  it("reports a broken config file instead of ignoring it", async () => {
    fs.writeFileSync(t.cli.configPath, "{ not json");
    const r = await t.cli.run(["config", "show"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /Failed to read config/);
  });
});

describe("config show / get", () => {
  const t = useCli();
  const redacted = (token: string): string => `${token.slice(0, 6)}…(${token.length} chars)`;

  it("shows tokens shortened, never in full", async () => {
    const r = await t.cli.run(["config", "show"]);
    assert.equal(r.code, 0);
    assert.ok(!r.stdout.includes(TOKEN));
    assert.ok(!r.stdout.includes(REFRESH_TOKEN));
    assert.ok(r.stdout.includes(redacted(TOKEN)));
    assert.ok(r.stdout.includes(redacted(REFRESH_TOKEN)));
    assert.match(r.stdout, new RegExp(`defaultDeviceId = "${DEVICE}"`));
  });

  it("shortens tokens in --json output too", async () => {
    const r = await t.cli.run(["config", "show", "--json"]);
    const shown = JSON.parse(r.stdout) as Record<string, unknown>;
    assert.equal(shown.accessToken, redacted(TOKEN));
    assert.equal(shown.refreshToken, redacted(REFRESH_TOKEN));
    assert.equal(shown.defaultDeviceId, DEVICE);
  });

  it("shows full tokens only with --raw", async () => {
    const r = await t.cli.run(["config", "show", "--raw", "--json"]);
    const shown = JSON.parse(r.stdout) as Record<string, unknown>;
    assert.equal(shown.accessToken, TOKEN);
    assert.equal(shown.refreshToken, REFRESH_TOKEN);
  });

  it("config get prints one value", async () => {
    const r = await t.cli.run(["config", "get", "defaultDeviceId"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, `${DEVICE}\n`);
  });

  it("config get exits 1 and prints nothing for an unset key", async () => {
    const r = await t.cli.run(["config", "get", "email"]);
    assert.equal(r.code, 1);
    assert.equal(r.stdout, "");
  });

  it("never contacts the API", async () => {
    await t.cli.run(["config", "show"]);
    await t.cli.run(["config", "get", "env"]);
    await t.cli.run(["config", "path"]);
    assert.equal(t.cli.requests.length, 0);
  });
});

describe("config set / unset", () => {
  const t = useCli();

  it("stores a value and keeps the others", async () => {
    const before = t.cli.readConfig();
    const r = await t.cli.run(["config", "set", "defaultDeviceId", "another-device"]);
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.readConfig(), { ...before, defaultDeviceId: "another-device" });
  });

  it("refuses an unknown key with exit code 2", async () => {
    const before = t.cli.readConfig();
    const r = await t.cli.run(["config", "set", "apiKey", "x"]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /Unknown config key: apiKey/);
    assert.deepEqual(t.cli.readConfig(), before);
  });

  it("refuses an unknown environment with exit code 2", async () => {
    const r = await t.cli.run(["config", "set", "env", "staging"]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /env must be one of: dev, prod, local/);
    assert.equal(t.cli.readConfig().env, "prod");
  });

  it("removes a value with unset", async () => {
    const r = await t.cli.run(["config", "unset", "defaultDeviceId"]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.readConfig().defaultDeviceId, undefined);
    assert.equal(t.cli.readConfig().accessToken, TOKEN);
  });
});

describe("environments", () => {
  const t = useCli();

  // Without baseUrlOverride the CLI targets a real host. The network guard
  // blocks the request and reports the URL, which is what these tests read.
  for (const [env, url] of [
    ["prod", "https://api.boum.us/v1/devices/abc"],
    ["dev", "https://api-dev.boum.us/v1/devices/abc"],
    ["local", "http://localhost:3000/dev/v1/devices/abc"],
  ] as const) {
    it(`env ${env} targets ${url}`, async () => {
      t.cli.writeConfig({ env, accessToken: TOKEN });
      const r = await t.cli.run(["devices", "get", "abc"]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes(`blocked request to ${url}`), r.stderr);
      assert.equal(t.cli.requests.length, 0);
    });
  }

  it("baseUrlOverride takes precedence over the environment", async () => {
    t.cli.patchConfig({ env: "dev" });
    const r = await t.cli.run(["devices", "get", "abc"]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.only.path, "/devices/abc");
  });

  it("--env switches the environment and remembers it", async () => {
    t.cli.writeConfig({ env: "prod", accessToken: TOKEN });
    const first = await t.cli.run(["--env", "dev", "devices", "get", "abc"]);
    assert.ok(first.stderr.includes("blocked request to https://api-dev.boum.us/v1/devices/abc"), first.stderr);
    assert.equal(t.cli.readConfig().env, "dev");

    const second = await t.cli.run(["devices", "get", "abc"]);
    assert.ok(second.stderr.includes("blocked request to https://api-dev.boum.us/v1/devices/abc"), second.stderr);
  });

  it("--env refuses an unknown environment and does not run the command", async () => {
    const r = await t.cli.run(["--env", "staging", "devices", "get", "abc"]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /--env must be one of: dev, prod, local/);
    assert.equal(t.cli.readConfig().env, "prod");
    assert.equal(t.cli.requests.length, 0);
  });
});
