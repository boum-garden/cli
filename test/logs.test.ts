// `devices logs`: which rows are shown, in which order, and how.
// The response shape below is what the live API returns: an array of rows
// with `timestamp` (RFC 3339), `timestamp_utc` (epoch seconds) and the alert
// payload flattened into `payload.<key>` fields.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEVICE, OTHER_DEVICE, useCli } from "./helpers";

function row(timestamp: string, fields: Record<string, unknown>): Record<string, unknown> {
  return {
    timestamp,
    timestamp_utc: Math.floor(new Date(timestamp).getTime() / 1000),
    device_id: DEVICE,
    ...fields,
  };
}

// Deliberately not in time order.
const ROWS = [
  row("2026-11-27T08:42:10.500Z", { type: "pumpStopped", level: "info", message: "Pump stopped", "payload.totalPumpedVolume": 12.5, "payload.averageSystemCurrent": 0.8 }),
  row("2026-11-27T08:40:00.100Z", { type: "ntpSyncFailed", level: "warning", message: "NTP sync failed", "payload.retries": 3 }),
  row("2026-11-27T08:41:00.900Z", { type: "reset", level: "error", message: "Brownout" }),
  row("2026-11-27T08:40:30.000Z", { type: "pumpStarted", level: "info", message: "Pump started", "payload.source": "cron_slot_1" }),
];

/** First column (the timestamp) of every table row, skipping the two header lines. */
function timestamps(stdout: string): string[] {
  return stdout.trimEnd().split("\n").slice(2).map((line) => line.split(/\s+/)[0] ?? "");
}

describe("devices logs", () => {
  const t = useCli();

  it("reads the logs of the default device", async () => {
    await t.cli.run(["devices", "logs"]);
    assert.equal(t.cli.only.method, "GET");
    assert.equal(t.cli.only.path, `/devices/${DEVICE}/log`);
  });

  it("reads the logs of an explicit device", async () => {
    await t.cli.run(["devices", "logs", OTHER_DEVICE]);
    assert.equal(t.cli.only.path, `/devices/${OTHER_DEVICE}/log`);
  });

  it("prints a table, oldest entry first", async () => {
    t.cli.reply = () => ({ body: { data: ROWS } });
    const r = await t.cli.run(["devices", "logs"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout.split("\n")[0] ?? "", /^timestamp\s+type\s+level\s+message\s+payload/);
    assert.deepEqual(timestamps(r.stdout), [
      "2026-11-27T08:40:00.100Z",
      "2026-11-27T08:40:30.000Z",
      "2026-11-27T08:41:00.900Z",
      "2026-11-27T08:42:10.500Z",
    ]);
  });

  it("shows the payload as key=value pairs", async () => {
    t.cli.reply = () => ({ body: { data: ROWS } });
    const r = await t.cli.run(["devices", "logs"]);
    assert.match(r.stdout, /NTP sync failed\s+retries=3/);
    assert.match(r.stdout, /Pump started\s+source=cron_slot_1/);
    assert.match(r.stdout, /totalPumpedVolume=12\.5/);
    assert.match(r.stdout, /averageSystemCurrent=0\.8/);
  });

  it("filters by --type", async () => {
    t.cli.reply = () => ({ body: { data: ROWS } });
    const r = await t.cli.run(["devices", "logs", "--type", "reset"]);
    assert.deepEqual(timestamps(r.stdout), ["2026-11-27T08:41:00.900Z"]);
  });

  it("filters by --level", async () => {
    t.cli.reply = () => ({ body: { data: ROWS } });
    const r = await t.cli.run(["devices", "logs", "--level", "info"]);
    assert.deepEqual(timestamps(r.stdout), ["2026-11-27T08:40:30.000Z", "2026-11-27T08:42:10.500Z"]);
  });

  for (const [level, count] of [
    ["info", 2],
    ["warning", 1],
    ["error", 1],
    ["debug", 0],
  ] as const) {
    it(`accepts --level ${level}`, async () => {
      t.cli.reply = () => ({ body: { data: ROWS } });
      const r = await t.cli.run(["devices", "logs", "--level", level, "--json"]);
      assert.equal(r.code, 0);
      const levels = (JSON.parse(r.stdout) as { level: string }[]).map((entry) => entry.level);
      assert.deepEqual(levels, Array(count).fill(level));
    });
  }

  // A level that does not exist used to match nothing and print (empty),
  // which reads as "this device has no logs".
  for (const level of ["warn", "err", "information", "WARNING", "Info", "info,error", " info", ""]) {
    it(`refuses --level '${level}' before sending anything`, async () => {
      t.cli.reply = () => ({ body: { data: ROWS } });
      const r = await t.cli.run(["devices", "logs", "--level", level]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes(`unknown --level '${level}'. Allowed: info, warning, error, debug`), r.stderr);
      assert.equal(r.stdout, "");
      assert.equal(t.cli.requests.length, 0);
    });
  }

  it("refuses an unknown --level with --json too, printing no JSON", async () => {
    t.cli.reply = () => ({ body: { data: ROWS } });
    const r = await t.cli.run(["devices", "logs", "--level", "warn", "--json"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /unknown --level 'warn'/);
    assert.equal(r.stdout, "");
    assert.equal(t.cli.requests.length, 0);
  });

  it("combines --type and --level", async () => {
    t.cli.reply = () => ({ body: { data: ROWS } });
    const r = await t.cli.run(["devices", "logs", "--level", "info", "--type", "pumpStarted"]);
    assert.deepEqual(timestamps(r.stdout), ["2026-11-27T08:40:30.000Z"]);
  });

  it("filters in the CLI and does not send the filters to the API", async () => {
    await t.cli.run(["devices", "logs", "--type", "reset", "--level", "error"]);
    assert.deepEqual(t.cli.only.query, { timeStart: "-24h" });
  });

  it("prints (empty) when nothing matches", async () => {
    t.cli.reply = () => ({ body: { data: ROWS } });
    const r = await t.cli.run(["devices", "logs", "--type", "doesNotExist"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout.trim(), "(empty)");
  });

  it("prints (empty) when the device has no logs", async () => {
    t.cli.reply = () => ({ body: { data: [] } });
    const r = await t.cli.run(["devices", "logs"]);
    assert.equal(r.stdout.trim(), "(empty)");
  });

  it("emits the complete rows as JSON, sorted and filtered", async () => {
    t.cli.reply = () => ({ body: { data: ROWS } });
    const r = await t.cli.run(["devices", "logs", "--level", "info", "--json"]);
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.stdout), [ROWS[3], ROWS[0]]);
  });

  it("emits an empty JSON array when nothing matches", async () => {
    t.cli.reply = () => ({ body: { data: ROWS } });
    const r = await t.cli.run(["devices", "logs", "--type", "doesNotExist", "--json"]);
    assert.deepEqual(JSON.parse(r.stdout), []);
  });

  it("reports an API error and exits non-zero", async () => {
    t.cli.reply = () => ({ status: 500, body: { message: "Error occurred while getting device logs" } });
    const r = await t.cli.run(["devices", "logs"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /500/);
    assert.match(r.stderr, /Error occurred while getting device logs/);
    assert.equal(r.stdout, "");
  });
});
