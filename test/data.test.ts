// `data get` and the `last-*` shortcuts: which device and which query the CLI
// derives from its positional arguments.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEVICE, OTHER_DEVICE, useCli } from "./helpers";

describe("data get", () => {
  const t = useCli();

  it("takes device, FROM and TO from three arguments", async () => {
    await t.cli.run(["data", "get", OTHER_DEVICE, "7d", "1h"]);
    assert.equal(t.cli.only.method, "GET");
    assert.equal(t.cli.only.path, `/devices/${OTHER_DEVICE}/data`);
    assert.deepEqual(t.cli.only.query, { interval: "1h", timeStart: "-7d", timeEnd: "-1h" });
  });

  it("uses the default device when both arguments are times", async () => {
    await t.cli.run(["data", "get", "7d", "now"]);
    assert.equal(t.cli.only.path, `/devices/${DEVICE}/data`);
    assert.deepEqual(t.cli.only.query, { interval: "1h", timeStart: "-7d" });
  });

  it("recognises a month offset as a time, not a device id", async () => {
    await t.cli.run(["data", "get", "1mo", "now"]);
    assert.equal(t.cli.only.path, `/devices/${DEVICE}/data`);
    assert.equal(t.cli.only.query.timeStart, "-1mo");
  });

  it("recognises two exact timestamps as times", async () => {
    await t.cli.run(["data", "get", "2026-12-01T08:50:00Z", "2026-12-01T09:20:00Z"]);
    assert.equal(t.cli.only.path, `/devices/${DEVICE}/data`);
    assert.equal(t.cli.only.query.timeStart, "2026-12-01T08:50:00Z");
    assert.equal(t.cli.only.query.timeEnd, "2026-12-01T09:20:00Z");
  });

  it("reads two arguments as device and FROM when the first is not a time", async () => {
    await t.cli.run(["data", "get", OTHER_DEVICE, "7d"]);
    assert.equal(t.cli.only.path, `/devices/${OTHER_DEVICE}/data`);
    assert.deepEqual(t.cli.only.query, { interval: "1h", timeStart: "-7d" });
  });

  it("reads a single argument as the device", async () => {
    await t.cli.run(["data", "get", OTHER_DEVICE]);
    assert.equal(t.cli.only.path, `/devices/${OTHER_DEVICE}/data`);
    assert.deepEqual(t.cli.only.query, { interval: "1h" });
  });

  it("uses the default device when no argument is given", async () => {
    await t.cli.run(["data", "get"]);
    assert.equal(t.cli.only.path, `/devices/${DEVICE}/data`);
  });

  it("lets --device name the device for a FROM/TO pair", async () => {
    await t.cli.run(["data", "get", "7d", "now", "--device", OTHER_DEVICE]);
    assert.equal(t.cli.only.path, `/devices/${OTHER_DEVICE}/data`);
    assert.equal(t.cli.only.query.timeStart, "-7d");
  });

  it("passes --interval through", async () => {
    await t.cli.run(["data", "get", DEVICE, "1h", "now", "--interval", "10s"]);
    assert.equal(t.cli.only.query.interval, "10s");
  });

  it("fails when no device is given and none is configured", async () => {
    t.cli.patchConfig({ defaultDeviceId: undefined });
    const r = await t.cli.run(["data", "get", "7d", "now"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /deviceId required/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("explains that a shortcut is a separate command", async () => {
    const r = await t.cli.run(["data", "get", "last-hour", DEVICE]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /'last-hour' is a separate command/);
    assert.match(r.stderr, new RegExp(`boum data last-hour ${DEVICE}`));
    assert.equal(t.cli.requests.length, 0);
  });

  it("prints the data without the API's envelope", async () => {
    const data = {
      details: { deviceId: DEVICE, timeStart: "-1h", timeEnd: "0h", interval: "1h" },
      timeSeries: { temperature: [{ x: "2026-12-01T09:00:00Z", y: 21.5 }] },
    };
    t.cli.reply = () => ({ body: { data, message: "Device timeseries data was retrieved successfully" } });
    const r = await t.cli.run(["data", "get", DEVICE, "1h", "now", "--json"]);
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.stdout), data);
  });
});

describe("data shortcuts", () => {
  const t = useCli();

  for (const [command, query] of [
    ["last-hour", { timeStart: "-1h", interval: "10s" }],
    ["last-24h", {}],
    ["last-7d", { timeStart: "-7d", interval: "1h" }],
  ] as const) {
    it(`${command} asks the default device with ${JSON.stringify(query)}`, async () => {
      const r = await t.cli.run(["data", command]);
      assert.equal(r.code, 0);
      assert.equal(t.cli.only.path, `/devices/${DEVICE}/data`);
      assert.deepEqual(t.cli.only.query, query);
    });

    it(`${command} accepts an explicit device`, async () => {
      await t.cli.run(["data", command, OTHER_DEVICE]);
      assert.equal(t.cli.only.path, `/devices/${OTHER_DEVICE}/data`);
    });
  }
});
