// Device commands that read state or change settings: which endpoint they
// call, what they put into `state.desired`, and which input they refuse.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEVICE, OTHER_DEVICE, desired, useCli } from "./helpers";

describe("reading devices", () => {
  const t = useCli();

  for (const [command, suffix] of [
    ["get", ""],
    ["owner", "/owner"],
  ] as const) {
    it(`devices ${command} reads the default device`, async () => {
      const r = await t.cli.run(["devices", command]);
      assert.equal(r.code, 0);
      assert.equal(t.cli.only.method, "GET");
      assert.equal(t.cli.only.path, `/devices/${DEVICE}${suffix}`);
    });

    it(`devices ${command} reads an explicit device`, async () => {
      await t.cli.run(["devices", command, OTHER_DEVICE]);
      assert.equal(t.cli.only.path, `/devices/${OTHER_DEVICE}${suffix}`);
    });

    it(`devices ${command} fails without a device id or default`, async () => {
      t.cli.patchConfig({ defaultDeviceId: undefined });
      const r = await t.cli.run(["devices", command]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /deviceId required/);
      assert.equal(t.cli.requests.length, 0);
    });
  }

  it("escapes the device id in the URL", async () => {
    await t.cli.run(["devices", "get", "a/b c?d"]);
    assert.equal(t.cli.only.path, "/devices/a%2Fb%20c%3Fd");
    assert.deepEqual(t.cli.only.query, {});
  });

  it("prints the device without the API's envelope", async () => {
    const device = { state: { desired: { pumpState: "off" }, reported: { pumpState: "off" } }, flags: {} };
    t.cli.reply = () => ({ body: { data: device, message: "ok" } });
    const r = await t.cli.run(["devices", "get"]);
    assert.deepEqual(JSON.parse(r.stdout), device);
  });

  it("lists claimed devices as a table, naming the serial number deviceId", async () => {
    t.cli.reply = () => ({
      body: {
        data: [
          { serialNumber: "serial-a", id: "serial-a", state: "claimed", lastSeen: { _seconds: 1796140000, _nanoseconds: 0 }, createdAt: { _seconds: 1780000000, _nanoseconds: 500_000_000 } },
          { id: "only-id-b", state: "claimed" },
        ],
      },
    });
    const r = await t.cli.run(["devices", "list-claimed"]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.only.path, "/devices/claimed");
    const [header, , first, second] = r.stdout.split("\n");
    assert.match(header ?? "", /^deviceId\s+state\s+lastSeen\s+createdAt/);
    assert.match(first ?? "", /^serial-a\s+claimed\s+2026-12-01T15:46:40\.000Z\s+2026-05-28T20:26:40\.500Z/);
    assert.match(second ?? "", /^only-id-b\s+claimed/);
  });

  it("lists claimed devices as the API's own JSON with --json", async () => {
    const devices = [{ serialNumber: "serial-a", id: "serial-a", state: "claimed" }];
    t.cli.reply = () => ({ body: { data: devices } });
    const r = await t.cli.run(["devices", "list-claimed", "--json"]);
    assert.deepEqual(JSON.parse(r.stdout), devices);
  });
});

describe("devices claim", () => {
  const t = useCli();

  it("claims a device for the signed-in user", async () => {
    const r = await t.cli.run(["devices", "claim", DEVICE]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.only.method, "PUT");
    assert.equal(t.cli.only.path, `/devices/${DEVICE}/claim`);
  });

  it("claims a device for another user", async () => {
    await t.cli.run(["devices", "claim", DEVICE, "user-42"]);
    assert.equal(t.cli.only.method, "PUT");
    assert.equal(t.cli.only.path, `/devices/${DEVICE}/claim/user-42`);
  });
});

describe("devices update", () => {
  const t = useCli();

  it("parses --set values as JSON where possible, otherwise as text", async () => {
    const r = await t.cli.run(["devices", "update", DEVICE, "--set", "pumpState=off", "minFlowRate=0.11", "flag=true", "count=3", "note=a=b"]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.only.method, "PATCH");
    assert.equal(t.cli.only.path, `/devices/${DEVICE}`);
    assert.deepEqual(t.cli.only.body, desired({ pumpState: "off", minFlowRate: 0.11, flag: true, count: 3, note: "a=b" }));
  });

  it("sends --desired as given", async () => {
    await t.cli.run(["devices", "update", "--desired", '{"pumpState":"off","maxPumpDuration":"40min"}']);
    assert.equal(t.cli.only.path, `/devices/${DEVICE}`);
    assert.deepEqual(t.cli.only.body, desired({ pumpState: "off", maxPumpDuration: "40min" }));
  });

  it("lets --set override keys from --desired", async () => {
    await t.cli.run(["devices", "update", "--desired", '{"a":1,"b":"x"}', "--set", "b=y"]);
    assert.deepEqual(t.cli.only.body, desired({ a: 1, b: "y" }));
  });

  for (const [label, args] of [
    ["nothing to change", ["devices", "update", DEVICE]],
    ["a --set entry without '='", ["devices", "update", DEVICE, "--set", "pumpState"]],
    ["--desired that is not JSON", ["devices", "update", DEVICE, "--desired", "{pumpState: off}"]],
  ] as const) {
    it(`refuses ${label}`, async () => {
      const r = await t.cli.run([...args]);
      assert.equal(r.code, 1);
      assert.equal(t.cli.requests.length, 0);
    });
  }
});

describe("devices refill", () => {
  const t = useCli();

  for (const [args, fields] of [
    [["--enabled", "on"], { dailyRefill: "on" }],
    [["--time", "07:30"], { refillTimeOne: "07:30" }],
    [["--slot", "1", "--enabled", "off", "--time", "07:30"], { dailyRefill: "off", refillTimeOne: "07:30" }],
    [["--slot", "2", "--enabled", "on", "--time", "12:00"], { dailyRefillTwo: "on", refillTimeTwo: "12:00" }],
    [["--slot", "3", "--time", "18:45"], { refillTimeThree: "18:45" }],
    [["--slot", "3", "--enabled", "off"], { dailyRefillThree: "off" }],
  ] as const) {
    it(`maps ${args.join(" ")} to ${JSON.stringify(fields)}`, async () => {
      const r = await t.cli.run(["devices", "refill", ...args]);
      assert.equal(r.code, 0);
      assert.equal(t.cli.only.method, "PATCH");
      assert.equal(t.cli.only.path, `/devices/${DEVICE}`);
      assert.deepEqual(t.cli.only.body, desired(fields));
    });
  }

  for (const [args, message] of [
    [["--slot", "4", "--enabled", "on"], /--slot must be 1, 2, or 3/],
    [["--slot", "0", "--time", "07:30"], /--slot must be 1, 2, or 3/],
    [["--enabled", "yes"], /--enabled must be 'on' or 'off'/],
    [[], /refill needs at least one of --enabled, --time/],
  ] as const) {
    it(`refuses 'refill ${args.join(" ")}'`, async () => {
      const r = await t.cli.run(["devices", "refill", ...args]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, message);
      assert.equal(t.cli.requests.length, 0);
    });
  }
});

describe("devices tune", () => {
  const t = useCli();

  it("sends every tuning field in the format the device expects", async () => {
    const r = await t.cli.run([
      "devices", "tune", OTHER_DEVICE,
      "--max-pump-duration", "40min",
      "--refill-interval", "7days",
      "--max-pub-interval", "60s",
      "--h-max-pub-interval", "90s",
      "--leakage-detection", "on",
      "--min-flow-rate", "0.11",
    ]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.only.method, "PATCH");
    assert.equal(t.cli.only.path, `/devices/${OTHER_DEVICE}`);
    assert.deepEqual(
      t.cli.only.body,
      desired({
        maxPumpDuration: "40min",
        refillInterval: "7days",
        maxPubInterval: "60s",
        hMaxPubInterval: "90s",
        leakageDetection: "on",
        minFlowRate: 0.11,
      }),
    );
  });

  it("sends only the fields that were given", async () => {
    await t.cli.run(["devices", "tune", "--leakage-detection", "off"]);
    assert.deepEqual(t.cli.only.body, desired({ leakageDetection: "off" }));
  });

  it("removes spaces inside a duration", async () => {
    await t.cli.run(["devices", "tune", "--max-pump-duration", "40 min"]);
    assert.deepEqual(t.cli.only.body, desired({ maxPumpDuration: "40min" }));
  });

  it("sends the flow rate as a number, not text", async () => {
    await t.cli.run(["devices", "tune", "--min-flow-rate", "0.5"]);
    assert.deepEqual(t.cli.only.body, desired({ minFlowRate: 0.5 }));
  });

  for (const [args, message] of [
    [["--max-pump-duration", "40"], /--max-pump-duration expects digits followed by 'min'/],
    [["--max-pump-duration", "40s"], /--max-pump-duration expects digits followed by 'min'/],
    [["--max-pump-duration", "1.5min"], /--max-pump-duration expects digits followed by 'min'/],
    [["--refill-interval", "7d"], /--refill-interval expects digits followed by 'days'/],
    [["--max-pub-interval", "1min"], /--max-pub-interval expects digits followed by 's'/],
    [["--h-max-pub-interval", "90"], /--h-max-pub-interval expects digits followed by 's'/],
    [["--leakage-detection", "maybe"], /--leakage-detection must be 'on' or 'off'/],
    [["--min-flow-rate", "fast"], /--min-flow-rate must be a number/],
    [[], /tune needs at least one of/],
  ] as const) {
    it(`refuses 'tune ${args.join(" ")}'`, async () => {
      const r = await t.cli.run(["devices", "tune", ...args]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, message);
      assert.equal(t.cli.requests.length, 0);
    });
  }

  it("sends nothing when one of several fields is invalid", async () => {
    const r = await t.cli.run(["devices", "tune", "--leakage-detection", "on", "--max-pump-duration", "forever"]);
    assert.equal(r.code, 1);
    assert.equal(t.cli.requests.length, 0);
  });
});
