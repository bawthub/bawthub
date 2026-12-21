import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Quat } from "@/lib/avatarPoseAnimation";
import { poseEdits } from "./clipEdit";

const rotX = (a: number): Quat => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];

describe("poseEdits", () => {
  it("compares each key with the nearest original key, even when two sit within snap", () => {
    const original = [
      { t: 0.272, bones: { hips: rotX(0.5) } },
      { t: 0.3, bones: { hips: rotX(0) } },
    ];
    assert.deepEqual(poseEdits(original, original, 1), []);
  });

  it("reports a joint the person turned", () => {
    const original = [{ t: 0, bones: { leftHand: rotX(0) } }];
    const edits = poseEdits(original, [{ t: 0, bones: { leftHand: rotX(0.4) } }], 1);
    assert.equal(edits.length, 1);
    assert.equal(edits[0].bone, "leftHand");
  });
});
