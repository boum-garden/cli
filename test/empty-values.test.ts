// An option or argument that is given but empty is refused, everywhere.
//
// An empty value is almost always an unset shell variable, as in
// `boum devices tune "$DEVICE" --min-flow-rate "$RATE"`. Before this was
// checked, such a command quietly did something else: it acted on the default
// device, changed slot 1, sent a flow rate of 0, or ran against the stored
// environment.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEVICE, useCli } from "./helpers";

const EMPTY = "";

describe("empty values", () => {
  const t = useCli();

  for (const [label, args] of [
    // The device a command acts on
    ["deviceId of devices get", ["devices", "get", EMPTY]],
    ["deviceId of devices owner", ["devices", "owner", EMPTY]],
    ["deviceId of devices logs", ["devices", "logs", EMPTY]],
    ["deviceId of devices update", ["devices", "update", EMPTY, "--set", "pumpState=off"]],
    ["deviceId of devices refill", ["devices", "refill", EMPTY, "--enabled", "on"]],
    ["deviceId of devices tune", ["devices", "tune", EMPTY, "--leakage-detection", "on"]],
    ["deviceId of devices pump", ["devices", "pump", EMPTY, "off"]],
    ["deviceId of devices cmd", ["devices", "cmd", EMPTY, "resetLastPumped"]],
    ["deviceId of devices claim", ["devices", "claim", EMPTY]],
    ["userId of devices claim", ["devices", "claim", DEVICE, EMPTY]],
    ["deviceId of devices unclaim", ["devices", "unclaim", EMPTY, "--yes"]],
    ["deviceId of data get", ["data", "get", EMPTY]],
    ["deviceId of data get with FROM and TO", ["data", "get", EMPTY, "7d", "now"]],
    ["deviceId of data last-hour", ["data", "last-hour", EMPTY]],
    ["--device of data get", ["data", "get", "7d", "now", "--device", EMPTY]],
    // What a command changes
    ["--desired of devices update", ["devices", "update", "--desired", EMPTY, "--set", "pumpState=off"]],
    ["the key in --set of devices update", ["devices", "update", "--set", "=off"]],
    ["--slot of devices refill", ["devices", "refill", "--slot", EMPTY, "--enabled", "on"]],
    ["--enabled of devices refill", ["devices", "refill", "--enabled", EMPTY, "--time", "07:30"]],
    ["--time of devices refill", ["devices", "refill", "--time", EMPTY, "--enabled", "on"]],
    ["--max-pump-duration of devices tune", ["devices", "tune", "--max-pump-duration", EMPTY, "--leakage-detection", "on"]],
    ["--refill-interval of devices tune", ["devices", "tune", "--refill-interval", EMPTY, "--leakage-detection", "on"]],
    ["--max-pub-interval of devices tune", ["devices", "tune", "--max-pub-interval", EMPTY, "--leakage-detection", "on"]],
    ["--h-max-pub-interval of devices tune", ["devices", "tune", "--h-max-pub-interval", EMPTY, "--leakage-detection", "on"]],
    ["--leakage-detection of devices tune", ["devices", "tune", "--leakage-detection", EMPTY, "--min-flow-rate", "0.2"]],
    ["--min-flow-rate of devices tune", ["devices", "tune", "--min-flow-rate", EMPTY]],
    ["a blank --min-flow-rate of devices tune", ["devices", "tune", "--min-flow-rate", "   "]],
    // What a command reads
    ["--from of devices logs", ["devices", "logs", "--from", EMPTY]],
    ["--to of devices logs", ["devices", "logs", "--to", EMPTY]],
    ["--type of devices logs", ["devices", "logs", "--type", EMPTY]],
    ["--level of devices logs", ["devices", "logs", "--level", EMPTY]],
    ["FROM of data get", ["data", "get", DEVICE, EMPTY, "now"]],
    ["TO of data get", ["data", "get", DEVICE, "7d", EMPTY]],
    ["--interval of data get", ["data", "get", DEVICE, "7d", "now", "--interval", EMPTY]],
    // Signing in
    ["--email of auth signin", ["auth", "signin", "--email", EMPTY, "--password", "s3cret"]],
    ["--password of auth signin", ["auth", "signin", "--email", "gardener@example.com", "--password", EMPTY]],
  ] as const) {
    it(`refuses an empty ${label} and sends nothing`, async () => {
      const r = await t.cli.run([...args]);
      assert.equal(r.code, 1, r.stderr);
      assert.match(r.stderr, /must not be empty|unknown --level ''|--set expects key=value/);
      assert.equal(r.stdout, "");
      assert.equal(t.cli.requests.length, 0);
    });
  }

  // The case that sent a real value: Number("") is 0.
  it("does not turn an empty --min-flow-rate into 0", async () => {
    const r = await t.cli.run(["devices", "tune", "--min-flow-rate", EMPTY]);
    assert.match(r.stderr, /--min-flow-rate must not be empty/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("does not let an empty deviceId fall back to the default device", async () => {
    const r = await t.cli.run(["devices", "tune", EMPTY, "--leakage-detection", "off"]);
    assert.match(r.stderr, /deviceId must not be empty/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("does not let an empty userId turn a claim for someone else into a claim for yourself", async () => {
    const r = await t.cli.run(["devices", "claim", DEVICE, EMPTY]);
    assert.match(r.stderr, /userId must not be empty/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("refuses an empty --env instead of running against the stored environment", async () => {
    const r = await t.cli.run(["--env", EMPTY, "devices", "pump", "off"]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /--env must be one of: dev, prod, local/);
    assert.equal(t.cli.readConfig().env, "prod");
    assert.equal(t.cli.requests.length, 0);
  });

  for (const key of ["defaultDeviceId", "baseUrlOverride", "email", "env"]) {
    it(`refuses 'config set ${key}' with an empty value and points at unset`, async () => {
      const before = t.cli.readConfig();
      const r = await t.cli.run(["config", "set", key, EMPTY]);
      assert.equal(r.code, 2);
      assert.match(r.stderr, new RegExp(`value for ${key} must not be empty; use 'boum config unset ${key}'`));
      assert.deepEqual(t.cli.readConfig(), before);
    });
  }

  it("still treats an option that is not given at all as not given", async () => {
    const r = await t.cli.run(["devices", "refill", "--enabled", "on"]);
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.body, { state: { desired: { dailyRefill: "on" } } });
  });
});
