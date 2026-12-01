import { Command } from "commander";
import { apiRequest, unwrap } from "../http";
import { loadConfig } from "../config";
import { printJson, printTable } from "../output";
import { given } from "../input";

// Sibling `data` subcommands, so `data get last-hour ...` can be caught early.
const DATA_SHORTCUTS = ["last-hour", "last-24h", "last-7d"];

// A relative offset: digits plus a unit. The API spells months `mo`; `M` is
// accepted as input too and translated.
const RELATIVE_TIME = /^-?(\d+)(mo|[smhdwMy])$/;

// An absolute time: a date, optionally followed by a time of day (seconds and
// fractions are optional) and a UTC offset. `T` or a space separates the two.
const ABSOLUTE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

// Anything that starts like a calendar date, in whatever spelling: `2026-12-1`,
// `2026/12/01`, `01.12.2026`, `2026-12-01T08:50:00+0100`. Much wider than
// ABSOLUTE_TIME on purpose; it only answers "is this meant as a time?" in
// looksLikeTime and never makes a value acceptable.
const DATE_LIKE = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})/;

/**
 * Read an absolute time strictly. JavaScript's own `Date` parser is not used
 * on user input: it accepts far too much and silently repairs what is wrong,
 * turning `2026-02-30` into 2 March and a bare `7` into July 2001.
 *
 * Returns undefined when the text does not have the shape of a date or time,
 * and throws when it has the shape but names no real point in time. A bare
 * date is midnight UTC; a time without an offset is the machine's local time.
 */
function parseAbsoluteTime(text: string, label: string, raw: string): Date | undefined {
  const m = ABSOLUTE_TIME.exec(text);
  if (!m) return undefined;
  const fail = (why: string): never => {
    throw new Error(`invalid ${label} '${raw}' — ${why}`);
  };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4] ?? 0);
  const minute = Number(m[5] ?? 0);
  const second = Number(m[6] ?? 0);
  const offset = m[7];

  // An impossible day rolls over into the next month, so a date is real only
  // if it comes back unchanged.
  const midnightUtc = new Date(Date.UTC(year, month - 1, day));
  if (
    midnightUtc.getUTCFullYear() !== year ||
    midnightUtc.getUTCMonth() !== month - 1 ||
    midnightUtc.getUTCDate() !== day
  ) {
    fail("there is no such date");
  }
  if (hour > 23 || minute > 59 || second > 59) fail("there is no such time of day");

  if (m[4] === undefined) return midnightUtc;

  if (offset !== undefined) {
    if (offset !== "Z" && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59)) {
      fail("there is no such UTC offset");
    }
    return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}${offset}`);
  }

  // No offset: local time. A time skipped by a clock change does not exist,
  // and the Date constructor would quietly move it an hour forward.
  const local = new Date(year, month - 1, day, hour, minute, second);
  if (local.getDate() !== day || local.getHours() !== hour || local.getMinutes() !== minute) {
    fail("that local time does not exist (clock change); add a UTC offset such as Z");
  }
  return local;
}

/**
 * Normalise one bound of a time window: a relative offset like `7d`, `1h`,
 * `30m` or `1mo` (a leading `-` is optional and added back for the server),
 * or an absolute date or time (see parseAbsoluteTime), which is sent in UTC
 * with its `Z` — the API rejects a time without an offset. Returns undefined
 * when no value was given, and throws a descriptive error for an empty value
 * and for anything it cannot read.
 *
 * `now` is only meaningful as the end: the API treats an omitted end as the
 * current time, so it becomes undefined there. As the start it is refused —
 * the window would be empty, and leaving the start out would make the API
 * fall back to its default of the last 24 hours.
 */
function parseTime(
  input: string | undefined,
  label: string,
  bound: "start" | "end",
): string | undefined {
  // Not given is fine; given but empty is not (see `given`).
  if (input === undefined) return undefined;
  const trimmed = given(input, label).trim();
  if (trimmed === "now") {
    if (bound === "end") return undefined;
    throw new Error(
      `invalid ${label} 'now' — the window would be empty; give a start in the ` +
        "past, such as 1h or 7d",
    );
  }
  // Relative offset into the past — accepted with or without a leading '-'.
  const rel = RELATIVE_TIME.exec(trimmed);
  if (rel) return `-${rel[1]}${rel[2] === "M" ? "mo" : rel[2]}`;
  const absolute = parseAbsoluteTime(trimmed, label, input);
  if (absolute) return absolute.toISOString().replace(/\.\d{3}Z$/, "Z");
  throw new Error(
    `invalid ${label} '${input}' — use ${bound === "end" ? "'now', " : ""}a relative ` +
      "offset like 7d, 1h or 30m, or an ISO 8601 timestamp such as 2026-12-01 " +
      "or 2026-12-01T08:50:00Z",
  );
}

/** Normalise the start of a time window (FROM / --from). See parseTime; `now` is refused. */
export function normalizeStartTime(input: string | undefined, label: string): string | undefined {
  return parseTime(input, label, "start");
}

/** Normalise the end of a time window (TO / --to). See parseTime; `now` means "until now". */
export function normalizeEndTime(input: string | undefined, label: string): string | undefined {
  return parseTime(input, label, "end");
}

function resolveDeviceId(explicit: string | undefined, optDevice: string | undefined): string {
  // An empty id must not fall through to the default device.
  const pick = given(explicit, "deviceId") ?? given(optDevice, "--device");
  if (pick !== undefined) return pick;
  const cfg = loadConfig();
  if (cfg.defaultDeviceId) return cfg.defaultDeviceId;
  throw new Error(
    "deviceId required. Pass it positionally, use --device <id>, or set `boum config set defaultDeviceId <id>`.",
  );
}

export function registerDataCommands(program: Command): void {
  const data = program.command("data").description("Query device telemetry data");

  data
    .command("get [arg1] [arg2] [arg3]")
    .description("Query device telemetry — GET /devices/:deviceId/data")
    .option("-d, --device <deviceId>", "Device id (overrides positional)")
    .option("-i, --interval <interval>", "Aggregation interval, e.g. 10s, 1m, 1h", "1h")
    .option("--json", "Emit JSON")
    .addHelpText(
      "after",
      "\nUsage:\n" +
        "  boum data get <deviceId> <FROM> <TO>\n" +
        "  boum data get <FROM> <TO>          (uses defaultDeviceId or --device)\n" +
        "\nFROM/TO accept a relative offset like 7d, 1h or 30m (counted back from\n" +
        "now) or an ISO 8601 timestamp. TO can also be 'now'.",
    )
    .action(
      async (
        arg1: string | undefined,
        arg2: string | undefined,
        arg3: string | undefined,
        opts: { device?: string; interval: string; json?: boolean },
      ) => {
        if (arg1 && DATA_SHORTCUTS.includes(arg1)) {
          throw new Error(
            `'${arg1}' is a separate command, not an argument to 'data get'. ` +
              `Try: boum data ${arg1} ${arg2 ?? "<deviceId>"}`,
          );
        }
        const device = given(opts.device, "--device");
        given(opts.interval, "--interval");
        let deviceId: string;
        let from: string | undefined;
        let to: string | undefined;
        if (arg3 !== undefined) {
          deviceId = given(arg1 as string, "deviceId");
          from = arg2;
          to = arg3;
        } else if (arg2 !== undefined) {
          if (device !== undefined) {
            deviceId = device;
            from = arg1;
            to = arg2;
          } else if (looksLikeTime(arg1) && looksLikeTime(arg2)) {
            deviceId = resolveDeviceId(undefined, undefined);
            from = arg1;
            to = arg2;
          } else {
            deviceId = given(arg1 as string, "deviceId");
            from = arg2;
          }
        } else {
          deviceId = resolveDeviceId(arg1, device);
        }

        const res = await apiRequest<unknown>({
          path: `/devices/${encodeURIComponent(deviceId)}/data`,
          query: {
            interval: opts.interval,
            timeStart: normalizeStartTime(from, "FROM"),
            timeEnd: normalizeEndTime(to, "TO"),
          },
          auth: true,
        });
        const body = unwrap<unknown>(res);
        if (opts.json) {
          printJson(body);
          return;
        }
        if (Array.isArray(body)) {
          printTable(body as Record<string, unknown>[]);
        } else {
          process.stdout.write(JSON.stringify(body, null, 2) + "\n");
        }
      },
    );

  data
    .command("last-24h [deviceId]")
    .description("Shortcut: last 24 hours at 1h interval")
    .option("--json", "Emit JSON")
    .action(async (deviceId: string | undefined, opts: { json?: boolean }) => {
      const id = resolveDeviceId(deviceId, undefined);
      const res = await apiRequest<unknown>({
        path: `/devices/${encodeURIComponent(id)}/data`,
        auth: true,
      });
      const body = unwrap<unknown>(res);
      if (opts.json) printJson(body);
      else if (Array.isArray(body)) printTable(body as Record<string, unknown>[]);
      else process.stdout.write(JSON.stringify(body, null, 2) + "\n");
    });

  data
    .command("last-7d [deviceId]")
    .description("Shortcut: last 7 days at 1h interval")
    .option("--json", "Emit JSON")
    .action(async (deviceId: string | undefined, opts: { json?: boolean }) => {
      const id = resolveDeviceId(deviceId, undefined);
      const res = await apiRequest<unknown>({
        path: `/devices/${encodeURIComponent(id)}/data`,
        query: { timeStart: "-7d", interval: "1h" },
        auth: true,
      });
      const body = unwrap<unknown>(res);
      if (opts.json) printJson(body);
      else if (Array.isArray(body)) printTable(body as Record<string, unknown>[]);
      else process.stdout.write(JSON.stringify(body, null, 2) + "\n");
    });

  data
    .command("last-hour [deviceId]")
    .description("Shortcut: last hour at 10s interval")
    .option("--json", "Emit JSON")
    .action(async (deviceId: string | undefined, opts: { json?: boolean }) => {
      const id = resolveDeviceId(deviceId, undefined);
      const res = await apiRequest<unknown>({
        path: `/devices/${encodeURIComponent(id)}/data`,
        query: { timeStart: "-1h", interval: "10s" },
        auth: true,
      });
      const body = unwrap<unknown>(res);
      if (opts.json) printJson(body);
      else if (Array.isArray(body)) printTable(body as Record<string, unknown>[]);
      else process.stdout.write(JSON.stringify(body, null, 2) + "\n");
    });
}

/**
 * Is this argument meant as a time? `data get <a> <b>` is <FROM> <TO> when
 * both look like times and <deviceId> <FROM> otherwise.
 *
 * This must say yes to everything parseTime accepts, and a test holds the two
 * together. Where it says no to a value parseTime would accept, a time ends
 * up as the device id of a request. So it trims as parseTime does, and it
 * goes by shape only, loosely: a date that is misspelled
 * (`2026-12-01T08:50:00+0100`) or does not exist (`2026-02-30`) counts as a
 * time here and is then refused by parseTime, by name. A device id is a UUID
 * and cannot start like a date.
 */
export function looksLikeTime(input: string | undefined): boolean {
  if (input === undefined) return false;
  const s = input.trim();
  if (s === "now") return true;
  return RELATIVE_TIME.test(s) || DATE_LIKE.test(s);
}
