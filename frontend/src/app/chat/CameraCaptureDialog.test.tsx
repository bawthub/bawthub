import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

// TASK-3068: desktop "Take photo" — the tile only appears when the browser
// reports a camera, and a blocked camera explains itself instead of hanging.

const win = new Window({ url: "http://localhost/chat" });
let devices: Array<{ kind: string; deviceId: string; label: string }> = [];
let getUserMedia: () => Promise<unknown> = () => Promise.reject(new win.DOMException("denied", "NotAllowedError"));
const listeners = new Set<() => void>();
const mediaDevices = {
  enumerateDevices: async () => devices,
  getUserMedia: () => getUserMedia(),
  addEventListener: (_: string, fn: () => void) => listeners.add(fn),
  removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
};
Object.defineProperty(win.navigator, "mediaDevices", { configurable: true, value: mediaDevices });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, HTMLElement: { configurable: true, value: win.HTMLElement },
  DOMException: { configurable: true, value: win.DOMException },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let mod: typeof import("./CameraCaptureDialog");
let root: import("react-dom/client").Root;
const host = win.document.createElement("div");
win.document.body.appendChild(host);
before(async () => {
  mod = await import("./CameraCaptureDialog");
  const { createRoot } = await import("react-dom/client");
  root = createRoot(host as unknown as Element);
});
after(() => act(() => root.unmount()));

let seen: boolean | null = null;
function Probe({ enabled }: { enabled: boolean }) {
  seen = mod.useHasCamera(enabled);
  return null;
}

test("useHasCamera follows the browser's camera list and plug/unplug", async () => {
  devices = [{ kind: "audioinput", deviceId: "a", label: "" }];
  await act(async () => root.render(<Probe enabled />));
  assert.equal(seen, false);
  devices = [...devices, { kind: "videoinput", deviceId: "v", label: "" }];
  await act(async () => { listeners.forEach((fn) => fn()); });
  assert.equal(seen, true);
});

test("useHasCamera stays off when disabled (phones keep their native sheet)", async () => {
  devices = [{ kind: "videoinput", deviceId: "v", label: "" }];
  await act(async () => root.render(<Probe enabled={false} />));
  assert.equal(seen, false);
});

test("a blocked camera shows how to allow it, and Take photo stays disabled", async () => {
  getUserMedia = () => Promise.reject(new win.DOMException("denied", "NotAllowedError"));
  await act(async () => root.render(<mod.default onClose={() => {}} onCapture={() => {}} />));
  const alert = win.document.querySelector('[role="alert"]');
  assert.match(alert?.textContent ?? "", /Camera access is blocked/);
  const shutter = [...win.document.querySelectorAll("button")].find((b) => b.textContent?.includes("Take photo"));
  assert.ok(shutter?.hasAttribute("disabled"));
});

function fakeStream(facingMode?: string) {
  const track = {
    stopped: false,
    onended: null as null | (() => void),
    stop() { this.stopped = true; },
    getSettings: () => ({ deviceId: "v1", facingMode }),
  };
  // happy-dom's video.srcObject only accepts its own MediaStream type.
  const stream = Object.assign(Object.create((win as unknown as { MediaStream: { prototype: object } }).MediaStream.prototype), {
    getTracks: () => [track], getVideoTracks: () => [track],
  });
  return { track, stream };
}
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.includes(label));

test("Try again re-requests the camera, and an unplugged camera shows the error again", async () => {
  devices = [{ kind: "videoinput", deviceId: "v1", label: "FaceTime HD Camera" }];
  getUserMedia = () => Promise.reject(new win.DOMException("busy", "NotReadableError"));
  await act(async () => root.render(<mod.default key="retry" onClose={() => {}} onCapture={() => {}} />));
  assert.match(win.document.querySelector('[role="alert"]')?.textContent ?? "", /in use by another app/);
  const { track, stream } = fakeStream();
  getUserMedia = () => Promise.resolve(stream);
  await act(async () => { button("Try again")?.click(); });
  assert.ok(win.document.querySelector('[role="alert"]') === null);
  assert.equal(button("Take photo")?.hasAttribute("disabled"), false);
  // A user-facing camera is mirrored in the preview.
  assert.match(win.document.querySelector("video")?.className ?? "", /-scale-x-100/);
  await act(async () => { track.onended?.(); });
  assert.ok(track.stopped);
  assert.match(win.document.querySelector('[role="alert"]')?.textContent ?? "", /disconnected/);
  assert.ok(button("Try again"));
});

test("a rear camera preview is not mirrored", async () => {
  getUserMedia = () => Promise.resolve(fakeStream("environment").stream);
  await act(async () => root.render(<mod.default key="rear" onClose={() => {}} onCapture={() => {}} />));
  assert.doesNotMatch(win.document.querySelector("video")?.className ?? "", /-scale-x-100/);
});

test("camera labels drop the USB id", () => {
  const dev = (label: string) => ({ label }) as MediaDeviceInfo;
  assert.equal(mod.cameraLabel(dev("FaceTime HD Camera (04f2:b6dd)")), "FaceTime HD Camera");
  assert.equal(mod.cameraLabel(dev("Back camera")), "Back camera");
  assert.equal(mod.cameraLabel(undefined), "");
});

test("error messages and file names", () => {
  assert.equal(mod.cameraErrorMessage(new win.DOMException("x", "NotFoundError")), "No camera was found.");
  assert.equal(mod.cameraErrorMessage(new win.DOMException("x", "NotReadableError")), "The camera is in use by another app.");
  assert.equal(mod.cameraErrorMessage(new Error("x")), "The camera couldn't start.");
  assert.equal(mod.photoFileName(new Date(2026, 0, 2, 3, 4, 5)), "photo-20260102-030405.jpg");
});
