import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chooseCallInputDevice } from "./callInputDevice";

const ANDROID = "Mozilla/5.0 (Linux; Android 15; SM-F956U) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36";
const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131 Safari/537.36";

const devices = (...inputs: Array<[string, string]>) => ({
  enumerateDevices: async () => [
    { kind: "audiooutput", deviceId: "out", label: "Speaker", groupId: "", toJSON() {} },
    ...inputs.map(([deviceId, label]) => ({ kind: "audioinput", deviceId, label, groupId: "", toJSON() {} })),
  ] as MediaDeviceInfo[],
});

describe("chooseCallInputDevice", () => {
  it("picks the Bluetooth hands-free input on Android", async () => {
    const choice = await chooseCallInputDevice(ANDROID, devices(["default", "Default"], ["mic1", "Speakerphone"], ["ear2", "Headset earpiece"], ["bt7", "Bluetooth headset"]));
    assert.equal(choice.deviceId, "bt7");
    assert.deepEqual(choice.inputs, ["Default", "Speakerphone", "Headset earpiece", "Bluetooth headset"]);
  });

  it("keeps the default input on Android with no Bluetooth input", async () => {
    // The exact list a Fold reported with nothing connected.
    const choice = await chooseCallInputDevice(ANDROID, devices(["default", "Default"], ["mic1", "Speakerphone"], ["ear2", "Headset earpiece"]));
    assert.equal(choice.deviceId, "default");
  });

  it("keeps the default input in the phone app, where Telecom owns the route", async () => {
    const choice = await chooseCallInputDevice(ANDROID, devices(["default", "Default"], ["bt7", "Bluetooth headset"]), true);
    assert.equal(choice.deviceId, "default");
  });

  it("keeps the default input off Android even when a Bluetooth input is listed", async () => {
    const choice = await chooseCallInputDevice(DESKTOP, devices(["default", "Default"], ["bt7", "Bluetooth headset"]));
    assert.equal(choice.deviceId, "default");
  });

  it("falls back to default when the device list fails", async () => {
    const choice = await chooseCallInputDevice(ANDROID, { enumerateDevices: async () => { throw new Error("no"); } });
    assert.deepEqual(choice, { deviceId: "default", inputs: [] });
  });
});
