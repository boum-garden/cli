// FROM/TO handling shared by `data get` and `devices logs`.
//
// What the API accepts was checked against the live service on 2026-12-01:
// an absolute time needs a UTC offset (`Z`), a bare date is fine, relative
// offsets use s/m/h/d/w/y and months are spelled `mo`. Anything else comes
// back as a generic 500, so the CLI has to get the format right itself.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeEndTime, normalizeStartTime } from "../src/commands/data";
import { DEVICE, useCli } from "./helpers";

// Both bounds share one parser. Only `now` is treated differently (see below).
for (const [bound, normalize] of [
  ["start", normalizeStartTime],
  ["end", normalizeEndTime],
] as const) {
  describe(`time format, ${bound} of the window`, () => {
    it("returns nothing for empty and missing input", () => {
      assert.equal(normalize("", "FROM"), undefined);
      assert.equal(normalize("   ", "FROM"), undefined);
      assert.equal(normalize(undefined, "FROM"), undefined);
    });

    for (const [input, expected] of [
      ["7d", "-7d"],
      ["-7d", "-7d"],
      ["1h", "-1h"],
      ["30m", "-30m"],
      ["90s", "-90s"],
      ["2w", "-2w"],
      ["1y", "-1y"],
      [" 24h ", "-24h"],
    ] as const) {
      it(`sends the relative offset '${input}' as ${expected}`, () => {
        assert.equal(normalize(input, "FROM"), expected);
      });
    }

    for (const [input, expected] of [
      ["1M", "-1mo"],
      ["1mo", "-1mo"],
      ["-3M", "-3mo"],
      ["12mo", "-12mo"],
    ] as const) {
      it(`sends months as 'mo': '${input}' becomes ${expected}`, () => {
        assert.equal(normalize(input, "FROM"), expected);
      });
    }

    it("keeps minutes and months apart", () => {
      assert.equal(normalize("1m", "FROM"), "-1m");
      assert.equal(normalize("1mo", "FROM"), "-1mo");
    });

    for (const [input, expected] of [
      ["2026-12-01T08:50:00Z", "2026-12-01T08:50:00Z"],
      ["2026-12-01T08:50:00.123Z", "2026-12-01T08:50:00Z"],
      ["2026-12-01T09:50:00+01:00", "2026-12-01T08:50:00Z"],
      ["2026-12-01T03:50:00-05:00", "2026-12-01T08:50:00Z"],
      ["2026-12-01", "2026-12-01T00:00:00Z"],
    ] as const) {
      it(`sends '${input}' as ${expected}`, () => {
        assert.equal(normalize(input, "FROM"), expected);
      });
    }

    it("always ends an absolute time in Z, which the API requires", () => {
      for (const input of ["2026-12-01T08:50:00", "2026-12-01 08:50", "2026-12-01", "Dec 1 2026 08:50"]) {
        assert.match(normalize(input, "FROM") ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, input);
      }
    });

    for (const input of ["abc", "1mon", "1h30m", "7 days", "yesterday", "2026-13-45"]) {
      it(`rejects '${input}' and names the argument`, () => {
        assert.throws(() => normalize(input, "--from"), new RegExp(`invalid --from '${input}'`));
      });
    }
  });
}

describe("'now' as a time", () => {
  it("as the end means 'until now', so no end is sent", () => {
    assert.equal(normalizeEndTime("now", "TO"), undefined);
    assert.equal(normalizeEndTime(" now ", "TO"), undefined);
  });

  it("as the start is refused, because the window would be empty", () => {
    assert.throws(() => normalizeStartTime("now", "--from"), /invalid --from 'now' — the window would be empty/);
    assert.throws(() => normalizeStartTime(" now ", "FROM"), /invalid FROM 'now'/);
  });

  it("is suggested in the error message for an end, not for a start", () => {
    assert.throws(() => normalizeEndTime("abc", "TO"), /use 'now', a relative offset/);
    assert.throws(() => normalizeStartTime("abc", "FROM"), (err: Error) => !err.message.includes("'now'"));
  });
});

describe("time arguments on the wire", () => {
  const t = useCli();

  it("data get sends exact timestamps with their Z", async () => {
    const r = await t.cli.run(["data", "get", DEVICE, "2026-12-01T08:50:00Z", "2026-12-01T09:20:00Z"]);
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.query, {
      interval: "1h",
      timeStart: "2026-12-01T08:50:00Z",
      timeEnd: "2026-12-01T09:20:00Z",
    });
  });

  it("devices logs sends exact timestamps with their Z", async () => {
    const r = await t.cli.run(["devices", "logs", "--from", "2026-12-01T08:50:00Z", "--to", "2026-12-01T09:20:00Z"]);
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.query, { timeStart: "2026-12-01T08:50:00Z", timeEnd: "2026-12-01T09:20:00Z" });
  });

  it("expands a bare date to midnight UTC", async () => {
    await t.cli.run(["data", "get", DEVICE, "2026-12-01", "now"]);
    assert.deepEqual(t.cli.only.query, { interval: "1h", timeStart: "2026-12-01T00:00:00Z" });
  });

  for (const [zone, expected] of [
    ["UTC", "2026-12-01T09:50:00Z"],
    ["Europe/Zurich", "2026-12-01T08:50:00Z"],
    ["America/New_York", "2026-12-01T14:50:00Z"],
  ] as const) {
    it(`reads a time without offset in the local zone (${zone})`, async () => {
      await t.cli.run(["devices", "logs", "--from", "2026-12-01 09:50"], { env: { TZ: zone } });
      assert.equal(t.cli.only.query.timeStart, expected);
    });
  }

  it("follows daylight saving time for local times", async () => {
    await t.cli.run(["devices", "logs", "--from", "2026-07-01 09:50"], { env: { TZ: "Europe/Zurich" } });
    assert.equal(t.cli.only.query.timeStart, "2026-07-01T07:50:00Z");
  });

  for (const month of ["1M", "1mo"]) {
    it(`data get sends '${month}' as -1mo`, async () => {
      await t.cli.run(["data", "get", DEVICE, month, "now"]);
      assert.equal(t.cli.only.query.timeStart, "-1mo");
    });

    it(`devices logs sends '--from ${month}' as -1mo`, async () => {
      await t.cli.run(["devices", "logs", "--from", month]);
      assert.equal(t.cli.only.query.timeStart, "-1mo");
    });
  }

  it("devices logs asks for the last 24 hours by default, with no end", async () => {
    await t.cli.run(["devices", "logs"]);
    assert.deepEqual(t.cli.only.query, { timeStart: "-24h" });
  });

  it("treats an empty --from as not given", async () => {
    await t.cli.run(["devices", "logs", "--from", ""]);
    assert.deepEqual(t.cli.only.query, { timeStart: "-24h" });
  });

  it("sends no end bound for 'now'", async () => {
    await t.cli.run(["devices", "logs", "--from", "7d", "--to", "now"]);
    assert.deepEqual(t.cli.only.query, { timeStart: "-7d" });
  });

  // A start of 'now' used to be dropped, and the API then answered with its
  // default window: `--from now` silently returned the last 24 hours.
  for (const args of [
    ["devices", "logs", "--from", "now"],
    ["devices", "logs", "--from", "now", "--to", "now"],
    ["data", "get", DEVICE, "now", "now"],
    ["data", "get", DEVICE, "now"],
    ["data", "get", "now", "1h"],
  ]) {
    it(`refuses 'now' as the start instead of returning the last 24 hours: boum ${args.join(" ")}`, async () => {
      const r = await t.cli.run(args);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /invalid (FROM|--from) 'now' — the window would be empty/);
      assert.equal(t.cli.requests.length, 0);
    });
  }

  it("sends both bounds for a relative window", async () => {
    await t.cli.run(["devices", "logs", "--from", "7d", "--to", "1h"]);
    assert.deepEqual(t.cli.only.query, { timeStart: "-7d", timeEnd: "-1h" });
  });

  it("accepts a leading minus on --from", async () => {
    await t.cli.run(["devices", "logs", "--from", "-24h"]);
    assert.equal(t.cli.only.query.timeStart, "-24h");
  });

  for (const args of [
    ["devices", "logs", "--from", "abc"],
    ["devices", "logs", "--to", "1mon"],
    ["data", "get", DEVICE, "abc", "now"],
    ["data", "get", DEVICE, "7d", "sometime"],
  ]) {
    it(`rejects a bad time before sending anything: boum ${args.join(" ")}`, async () => {
      const r = await t.cli.run(args);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /invalid (FROM|TO|--from|--to)/);
      assert.equal(t.cli.requests.length, 0);
    });
  }
});
