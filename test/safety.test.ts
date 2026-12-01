// Commands that act on a physical device: the pump, device commands and
// unclaiming. A wrong request here waters a garden or bricks Wi-Fi, so these
// tests pin down when the CLI asks first and what it sends.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEVICE, OTHER_DEVICE, desired, useCli } from "./helpers";

describe("devices pump", () => {
  const t = useCli();

  it("asks before turning the pump on and sends nothing when declined", async () => {
    const r = await t.cli.run(["devices", "pump", "on"], { stdin: "n\n" });
    assert.equal(r.code, 1);
    assert.match(r.stderr, new RegExp(`Turn the pump ON for device ${DEVICE}\\?`));
    assert.match(r.stderr, /aborted/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("treats an empty answer as no", async () => {
    const r = await t.cli.run(["devices", "pump", "on"], { stdin: "\n" });
    assert.equal(r.code, 1);
    assert.equal(t.cli.requests.length, 0);
  });

  it("sends nothing when stdin ends without an answer", async () => {
    await t.cli.run(["devices", "pump", "on"]);
    assert.equal(t.cli.requests.length, 0);
  });

  // With no terminal to answer (a script or cron job without --yes) the
  // command must fail, so the caller can tell the pump was not switched on.
  it("fails and points at --yes when stdin ends without an answer", async () => {
    const r = await t.cli.run(["devices", "pump", "on"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /aborted: no answer/);
    assert.match(r.stderr, /--yes/);
  });

  it("accepts an answer that is not followed by a newline", async () => {
    const r = await t.cli.run(["devices", "pump", "on"], { stdin: "y" });
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.body, desired({ pumpState: "on" }));
  });

  it("takes only the first line as the answer", async () => {
    const r = await t.cli.run(["devices", "pump", "on"], { stdin: "n\ny\n" });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /aborted/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("exits after the answer even if stdin stays open", async () => {
    const yes = await t.cli.run(["devices", "pump", "on"], { stdin: "y\n", keepStdinOpen: true });
    assert.equal(yes.code, 0);
    assert.deepEqual(t.cli.only.body, desired({ pumpState: "on" }));

    const no = await t.cli.run(["devices", "pump", "on"], { stdin: "n\n", keepStdinOpen: true });
    assert.equal(no.code, 1);
    assert.equal(t.cli.requests.length, 1);
  });

  it("does not wait for stdin when there is nothing to ask", async () => {
    const r = await t.cli.run(["devices", "pump", "off"], { keepStdinOpen: true });
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.body, desired({ pumpState: "off" }));
  });

  for (const answer of ["y", "yes", "Y", "YES"]) {
    it(`turns the pump on after the answer '${answer}'`, async () => {
      const r = await t.cli.run(["devices", "pump", "on"], { stdin: `${answer}\n` });
      assert.equal(r.code, 0);
      const req = t.cli.only;
      assert.equal(req.method, "PATCH");
      assert.equal(req.path, `/devices/${DEVICE}`);
      assert.deepEqual(req.body, desired({ pumpState: "on" }));
    });
  }

  it("skips the question with --yes", async () => {
    const r = await t.cli.run(["devices", "pump", "on", "--yes"]);
    assert.equal(r.code, 0);
    assert.doesNotMatch(r.stderr, /Turn the pump ON/);
    assert.deepEqual(t.cli.only.body, desired({ pumpState: "on" }));
  });

  it("turns the pump off without asking", async () => {
    const r = await t.cli.run(["devices", "pump", "off"]);
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.body, desired({ pumpState: "off" }));
  });

  it("uses an explicit device id when two arguments are given", async () => {
    await t.cli.run(["devices", "pump", OTHER_DEVICE, "on", "-y"]);
    assert.equal(t.cli.only.path, `/devices/${OTHER_DEVICE}`);
    assert.deepEqual(t.cli.only.body, desired({ pumpState: "on" }));
  });

  it("names the explicit device in the question", async () => {
    const r = await t.cli.run(["devices", "pump", OTHER_DEVICE, "on"], { stdin: "n\n" });
    assert.match(r.stderr, new RegExp(`device ${OTHER_DEVICE}`));
    assert.equal(t.cli.requests.length, 0);
  });

  for (const state of ["ON", "1", "true", "toggle"]) {
    it(`rejects the state '${state}' without sending anything`, async () => {
      const r = await t.cli.run(["devices", "pump", state, "-y"]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /pump state must be 'on' or 'off'/);
      assert.equal(t.cli.requests.length, 0);
    });
  }

  it("fails when no device is given and none is configured", async () => {
    t.cli.patchConfig({ defaultDeviceId: undefined });
    const r = await t.cli.run(["devices", "pump", "off"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /deviceId required/);
    assert.equal(t.cli.requests.length, 0);
  });
});

describe("devices cmd", () => {
  const t = useCli();

  for (const command of ["factoryReset", "restartdevice", "eraseAll", "resetWiFiCredentials;restartDevice"]) {
    it(`refuses '${command}', which is not on the allow list`, async () => {
      const r = await t.cli.run(["devices", "cmd", command, "-y"]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /unknown command/);
      assert.match(r.stderr, /Allowed: resetWiFiCredentials, restartDevice, resetLastPumped/);
      assert.equal(t.cli.requests.length, 0);
    });
  }

  it("asks before restartDevice and sends nothing when declined", async () => {
    const r = await t.cli.run(["devices", "cmd", "restartDevice"], { stdin: "n\n" });
    assert.equal(r.code, 1);
    assert.match(r.stderr, new RegExp(`restartDevice reboots device ${DEVICE}`));
    assert.equal(t.cli.requests.length, 0);
  });

  it("asks before resetWiFiCredentials and warns that it needs a visit", async () => {
    const r = await t.cli.run(["devices", "cmd", "resetWiFiCredentials"], { stdin: "n\n" });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /clears Wi-Fi/);
    assert.match(r.stderr, /re-provisioned in person/);
    assert.equal(t.cli.requests.length, 0);
  });

  for (const command of ["restartDevice", "resetWiFiCredentials"]) {
    it(`sends ${command} once confirmed`, async () => {
      const r = await t.cli.run(["devices", "cmd", command], { stdin: "y\n" });
      assert.equal(r.code, 0);
      const req = t.cli.only;
      assert.equal(req.method, "PATCH");
      assert.equal(req.path, `/devices/${DEVICE}`);
      assert.deepEqual(req.body, desired({ deviceCommands: [command] }));
    });

    it(`sends ${command} without asking when --yes is given`, async () => {
      const r = await t.cli.run(["devices", "cmd", command, "--yes"]);
      assert.equal(r.code, 0);
      assert.deepEqual(t.cli.only.body, desired({ deviceCommands: [command] }));
    });
  }

  for (const command of ["restartDevice", "resetWiFiCredentials"]) {
    it(`fails and sends nothing when the question for ${command} gets no answer`, async () => {
      const r = await t.cli.run(["devices", "cmd", command]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /aborted: no answer/);
      assert.equal(t.cli.requests.length, 0);
    });
  }

  it("sends resetLastPumped without asking", async () => {
    const r = await t.cli.run(["devices", "cmd", "resetLastPumped"]);
    assert.equal(r.code, 0);
    assert.deepEqual(t.cli.only.body, desired({ deviceCommands: ["resetLastPumped"] }));
  });

  it("uses an explicit device id when two arguments are given", async () => {
    await t.cli.run(["devices", "cmd", OTHER_DEVICE, "restartDevice", "-y"]);
    assert.equal(t.cli.only.path, `/devices/${OTHER_DEVICE}`);
    assert.deepEqual(t.cli.only.body, desired({ deviceCommands: ["restartDevice"] }));
  });

  it("checks the allow list on the command, not the device id", async () => {
    const r = await t.cli.run(["devices", "cmd", "restartDevice", "factoryReset", "-y"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /unknown command 'factoryReset'/);
    assert.equal(t.cli.requests.length, 0);
  });
});

describe("devices unclaim", () => {
  const t = useCli();

  it("asks first and sends nothing when declined", async () => {
    const r = await t.cli.run(["devices", "unclaim", DEVICE], { stdin: "n\n" });
    assert.equal(r.code, 1);
    assert.match(r.stderr, new RegExp(`Remove your claim on device ${DEVICE}\\?`));
    assert.equal(t.cli.requests.length, 0);
  });

  it("fails and sends nothing when the question gets no answer", async () => {
    const r = await t.cli.run(["devices", "unclaim", DEVICE]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /aborted: no answer/);
    assert.equal(t.cli.requests.length, 0);
  });

  it("deletes the claim once confirmed", async () => {
    const r = await t.cli.run(["devices", "unclaim", DEVICE], { stdin: "yes\n" });
    assert.equal(r.code, 0);
    assert.equal(t.cli.only.method, "DELETE");
    assert.equal(t.cli.only.path, `/devices/${DEVICE}/claim`);
  });

  it("deletes the claim without asking when -y is given", async () => {
    const r = await t.cli.run(["devices", "unclaim", DEVICE, "-y"]);
    assert.equal(r.code, 0);
    assert.equal(t.cli.only.method, "DELETE");
  });

  it("never falls back to the default device", async () => {
    const r = await t.cli.run(["devices", "unclaim", "-y"]);
    assert.notEqual(r.code, 0);
    assert.equal(t.cli.requests.length, 0);
  });
});
