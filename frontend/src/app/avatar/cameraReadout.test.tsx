import assert from "node:assert/strict";
import test from "node:test";
import { clearCamera, showCamera, useCameraReadout } from "./cameraReadout";

test("a camera move is shown as text, and a model change clears it", () => {
  showCamera({ x: 1, y: 1.456, z: -2 }, { x: 0, y: 1.2, z: 0 });
  assert.equal(useCameraReadout.getState().text, "pos [1.00, 1.46, -2.00]  tgt [0.00, 1.20, 0.00]");
  clearCamera();
  assert.equal(useCameraReadout.getState().text, "");
});
