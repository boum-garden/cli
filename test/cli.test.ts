// The program as a whole: version, help and unknown commands.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { useCli } from "./helpers";

describe("boum", () => {
  const t = useCli();

  it("reports the version from package.json", async () => {
    // Compiled layout: .test-build/test/<this file>, two levels below the repo root.
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8")) as { version: string };
    const r = await t.cli.run(["--version"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout.trim(), pkg.version);
  });

  it("lists the command groups in --help", async () => {
    const r = await t.cli.run(["--help"]);
    assert.equal(r.code, 0);
    for (const group of ["auth", "devices", "data", "config"]) {
      assert.match(r.stdout, new RegExp(`^\\s+${group}\\b`, "m"));
    }
  });

  it("documents every device command in 'devices --help'", async () => {
    const r = await t.cli.run(["devices", "--help"]);
    for (const command of ["list-claimed", "get", "owner", "claim", "unclaim", "update", "cmd", "pump", "refill", "tune", "logs"]) {
      assert.match(r.stdout, new RegExp(`^\\s+${command}\\b`, "m"), command);
    }
  });

  it("fails on an unknown command without contacting the API", async () => {
    const r = await t.cli.run(["devices", "explode"]);
    assert.notEqual(r.code, 0);
    assert.equal(t.cli.requests.length, 0);
  });
});
