// FROM/TO handling shared by `data get` and `devices logs`.
//
// What the API accepts was checked against the live service on 2026-12-01:
// an absolute time needs a UTC offset (`Z`), a bare date is fine, relative
// offsets use s/m/h/d/w/y and months are spelled `mo`. Anything else comes
// back as a generic 500, so the CLI has to get the format right itself.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { looksLikeTime, normalizeEndTime, normalizeStartTime } from "../src/commands/data";
import { DEVICE, OTHER_DEVICE, useCli } from "./helpers";

// Both bounds share one parser. Only `now` is treated differently (see below).
for (const [bound, normalize] of [
  ["start", normalizeStartTime],
  ["end", normalizeEndTime],
] as const) {
  describe(`time format, ${bound} of the window`, () => {
    it("returns nothing when no value was given", () => {
      assert.equal(normalize(undefined, "FROM"), undefined);
    });

    it("refuses a value that is given but empty", () => {
      assert.throws(() => normalize("", "--from"), /--from must not be empty/);
      assert.throws(() => normalize("   ", "FROM"), /FROM must not be empty/);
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
      ["2026-12-01 09:50:00+01:00", "2026-12-01T08:50:00Z"],
      ["2026-12-01T08:50Z", "2026-12-01T08:50:00Z"],
      ["2026-12-31T23:59:59.999Z", "2026-12-31T23:59:59Z"],
      ["2026-12-01", "2026-12-01T00:00:00Z"],
      ["2028-02-29", "2028-02-29T00:00:00Z"],
    ] as const) {
      it(`sends '${input}' as ${expected}`, () => {
        assert.equal(normalize(input, "FROM"), expected);
      });
    }

    it("always ends an absolute time in Z, which the API requires", () => {
      for (const input of ["2026-12-01T08:50:00", "2026-12-01 08:50", "2026-12-01", "2026-12-01T08:50"]) {
        assert.match(normalize(input, "FROM") ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, input);
      }
    });

    for (const input of ["abc", "1mon", "1h30m", "7 days", "yesterday", "2026-13-45"]) {
      it(`rejects '${input}' and names the argument`, () => {
        assert.throws(() => normalize(input, "--from"), new RegExp(`invalid --from '${input}'`));
      });
    }

    // The right shape, but no such date or time. JavaScript's Date parser
    // would repair these silently: 30 February becomes 2 March.
    for (const input of [
      "2026-02-30",
      "2026-04-31",
      "2025-02-29",
      "2026-13-01",
      "2026-00-10",
      "2026-12-00",
      "2026-12-32",
      "2026-12-01T24:00:00Z",
      "2026-12-01T23:60:00Z",
      "2026-12-01T23:59:60Z",
      "2026-12-01T08:50:00+24:00",
    ]) {
      it(`rejects '${input}', which does not exist`, () => {
        assert.throws(
          () => normalize(input, "--from"),
          (err: Error) => err.message.startsWith(`invalid --from '${input}' — there is no such`),
        );
      });
    }

    // Not a supported form. JavaScript's Date parser reads several of these
    // as dates: a bare `7` becomes July 2001.
    for (const input of [
      "7",
      "12",
      "2026",
      "1700000000",
      "Dec 1 2026 08:50",
      "2026-12-1",
      "26-12-01",
      "2026/12/01",
      "2026-12-01T08",
      "2026-12-01T08:50:00+0100",
      "2026-12-01T08:50:00 Z",
    ]) {
      it(`rejects '${input}', which is not a supported form`, () => {
        assert.throws(
          () => normalize(input, "--from"),
          (err: Error) => err.message.startsWith(`invalid --from '${input}' — use `),
        );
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

// `data get <a> <b>` takes <a> for a device id unless both arguments look like
// times. That is only safe while everything the parser accepts also looks like
// a time. Where the two disagree, a real time is sent as a device id.
describe("telling a time from a device id", () => {
  const TIMES = [
    "now",
    "7d",
    "-7d",
    "1h",
    "30m",
    "90s",
    "2w",
    "1y",
    "1M",
    "1mo",
    "-3M",
    "2026-12-01",
    "2028-02-29",
    "2026-12-01T08:50:00Z",
    "2026-12-01T08:50:00.123Z",
    "2026-12-01T09:50:00+01:00",
    "2026-12-01 09:50:00+01:00",
    "2026-12-01T08:50Z",
    "2026-12-01T08:50:00",
    "2026-12-01T08:50",
    "2026-12-01 08:50",
  ];
  const PADDING = [
    ["", ""],
    [" ", ""],
    ["", " "],
    ["  ", "  "],
    ["\t", "\n"],
  ] as const;

  function parses(input: string): boolean {
    return [normalizeStartTime, normalizeEndTime].some((normalize) => {
      try {
        normalize(input, "FROM");
        return true;
      } catch {
        return false;
      }
    });
  }

  it("counts everything the parser accepts as a time, padded or not", () => {
    let accepted = 0;
    for (const time of TIMES) {
      for (const [before, after] of PADDING) {
        const input = before + time + after;
        if (!parses(input)) continue;
        accepted++;
        assert.ok(
          looksLikeTime(input),
          `${JSON.stringify(input)} is accepted as a time, but data get would take it for a device id`,
        );
      }
    }
    // Every entry above is a valid time, so none may have been skipped.
    assert.equal(accepted, TIMES.length * PADDING.length);
  });

  it("counts a date as a time also when it is misspelled or does not exist", () => {
    for (const input of ["2026-02-30", " 2026-02-30", "2026-12-01T08:50:00+0100", "\t2026-12-1", "01.12.2026 "]) {
      assert.equal(looksLikeTime(input), true, JSON.stringify(input));
    }
  });

  it("does not count a device id as a time", () => {
    for (const id of [DEVICE, OTHER_DEVICE, "20261201-2222-4333-8444-555555555555", ` ${DEVICE}`, "", "  ", undefined]) {
      assert.equal(looksLikeTime(id), false, JSON.stringify(id));
    }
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

  // On 29 March 2026 clocks in Zurich jump from 02:00 to 03:00.
  it("refuses a local time that a clock change skips", async () => {
    const r = await t.cli.run(["devices", "logs", "--from", "2026-03-29 02:30"], { env: { TZ: "Europe/Zurich" } });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /that local time does not exist \(clock change\)/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("accepts that clock time where it exists, and with an explicit offset", async () => {
    await t.cli.run(["devices", "logs", "--from", "2026-03-29 02:30"], { env: { TZ: "UTC" } });
    await t.cli.run(["devices", "logs", "--from", "2026-03-29T02:30:00Z"], { env: { TZ: "Europe/Zurich" } });
    assert.deepEqual(
      t.cli.requests.map((req) => req.query.timeStart),
      ["2026-03-29T02:30:00Z", "2026-03-29T02:30:00Z"],
    );
  });

  for (const args of [
    ["devices", "logs", "--from", "2026-02-30"],
    ["devices", "logs", "--to", "2026-04-31"],
    ["data", "get", DEVICE, "2025-02-29", "now"],
    ["data", "get", DEVICE, "7d", "2026-12-01T24:00:00Z"],
  ]) {
    it(`refuses a date or time that does not exist: boum ${args.join(" ")}`, async () => {
      const r = await t.cli.run(args);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /there is no such (date|time of day)/);
      assert.equal(t.cli.requests.length, 0);
    });
  }

  it("reports a bad date as a bad date, not as an unknown device", async () => {
    const r = await t.cli.run(["data", "get", "2026-02-30", "now"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /invalid FROM '2026-02-30' — there is no such date/);
    assert.equal(t.cli.requests.length, 0);
  });

  // `data get <a> <b>` is either <FROM> <TO> or <deviceId> <FROM>. A date in a
  // form the CLI does not accept must still count as a time there. Otherwise
  // it is taken for the device id and a request goes out with TO as the start.
  for (const from of [
    "2026-12-01T08:50:00+0100",
    "2026-12-01T08:50:00z",
    "2026-12-01T8:50",
    "2026-12-1",
    "2026/12/01",
    "01.12.2026",
    "12/01/2026",
  ]) {
    for (const to of ["2026-12-02", "now"]) {
      it(`does not take an unsupported date for a device id: boum data get ${from} ${to}`, async () => {
        const r = await t.cli.run(["data", "get", from, to]);
        assert.equal(r.code, 1);
        assert.ok(r.stderr.includes(`invalid FROM '${from}' — use a relative offset`), r.stderr);
        assert.equal(t.cli.requests.length, 0);
      });
    }
  }

  it("names TO when the second of two times is in an unsupported form", async () => {
    const r = await t.cli.run(["data", "get", "2026-12-01", "2026-12-02T08:50:00+0100"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /invalid TO '2026-12-02T08:50:00\+0100' — use 'now', a relative offset/);
    assert.equal(t.cli.requests.length, 0);
  });

  // Device ids are UUIDs. One that starts with digits is still a device id.
  for (const id of [DEVICE, "20261201-2222-4333-8444-555555555555"]) {
    it(`still reads a device id followed by a start: boum data get ${id} 2026-12-01`, async () => {
      const r = await t.cli.run(["data", "get", id, "2026-12-01"]);
      assert.equal(r.code, 0);
      assert.equal(t.cli.only.path, `/devices/${id}/data`);
      assert.deepEqual(t.cli.only.query, { interval: "1h", timeStart: "2026-12-01T00:00:00Z" });
    });
  }

  // Stray whitespace, as a shell variable can carry it. The parser trims it,
  // so the <FROM> <TO> decision has to trim it as well.
  for (const [from, to, window] of [
    [" 2026-12-01", "2026-12-02", { timeStart: "2026-12-01T00:00:00Z", timeEnd: "2026-12-02T00:00:00Z" }],
    ["2026-12-01", " 2026-12-02", { timeStart: "2026-12-01T00:00:00Z", timeEnd: "2026-12-02T00:00:00Z" }],
    ["2026-12-01 ", "2026-12-02\n", { timeStart: "2026-12-01T00:00:00Z", timeEnd: "2026-12-02T00:00:00Z" }],
    [" 7d", "1d", { timeStart: "-7d", timeEnd: "-1d" }],
    ["7d ", " now", { timeStart: "-7d" }],
  ] as const) {
    it(`reads padded times as FROM and TO: boum data get ${JSON.stringify(from)} ${JSON.stringify(to)}`, async () => {
      const r = await t.cli.run(["data", "get", from, to]);
      assert.equal(r.code, 0);
      assert.equal(t.cli.only.path, `/devices/${DEVICE}/data`);
      assert.deepEqual(t.cli.only.query, { interval: "1h", ...window });
    });
  }

  for (const [from, to, message] of [
    [" 2026-02-30", "2026-12-02", "invalid FROM ' 2026-02-30' — there is no such date"],
    [" 2026-02-30", "now", "invalid FROM ' 2026-02-30' — there is no such date"],
    ["2026-12-01", " 2026-02-30", "invalid TO ' 2026-02-30' — there is no such date"],
    [" 2026-12-01T08:50:00+0100", "2026-12-02", "invalid FROM ' 2026-12-01T08:50:00+0100' — use a relative offset"],
  ] as const) {
    it(`refuses a padded bad date instead of sending it as a device id: boum data get ${JSON.stringify(from)} ${JSON.stringify(to)}`, async () => {
      const r = await t.cli.run(["data", "get", from, to]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes(message), r.stderr);
      assert.equal(t.cli.requests.length, 0);
    });
  }

  for (const args of [
    ["devices", "logs", "--from", "7"],
    ["devices", "logs", "--from", "Dec 1 2026"],
    ["data", "get", DEVICE, "2026", "now"],
  ]) {
    it(`refuses a time in an unsupported form: boum ${args.join(" ")}`, async () => {
      const r = await t.cli.run(args);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /invalid (FROM|--from) '.*' — use /);
      assert.equal(t.cli.requests.length, 0);
    });
  }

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

  // An empty --from used to count as "not given" and returned the last 24
  // hours. It is refused like every other empty value (see AGENTS.md, rule 3).
  for (const flag of ["--from", "--to"]) {
    it(`refuses an empty ${flag} instead of falling back to a default`, async () => {
      const r = await t.cli.run(["devices", "logs", flag, ""]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, new RegExp(`${flag} must not be empty`));
      assert.equal(t.cli.requests.length, 0);
    });
  }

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
