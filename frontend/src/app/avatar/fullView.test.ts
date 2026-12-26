import { it } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { clearOfBars, computeAutoPresets, poseBodyView } from "./constants";
import { ownView } from "./rememberedView";
import type { Preset } from "./types";

const FOV = 44;

function presetsFor(size: [number, number, number], aspect: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size));
  mesh.position.y = size[1] / 2;
  const scene = new THREE.Group().add(mesh);
  return computeAutoPresets(scene, { fov: FOV, aspect });
}

/** Where the model's outermost corners land, as shares of the canvas from its top and left. */
function drawn(view: Preset, [w, h, d]: [number, number, number], aspect: number) {
  const camera = new THREE.PerspectiveCamera(FOV, aspect, 0.01, 100);
  camera.position.set(...view.pos);
  camera.lookAt(...view.tgt);
  camera.updateMatrixWorld();
  const at = [-1, 1].flatMap((x) => [0, h].flatMap((y) => [-1, 1].map((z) =>
    new THREE.Vector3((x * w) / 2, y, (z * d) / 2).project(camera))));
  return {
    top: Math.min(...at.map((p) => (1 - p.y) / 2)),
    bottom: Math.max(...at.map((p) => (1 - p.y) / 2)),
    left: Math.min(...at.map((p) => (1 + p.x) / 2)),
    right: Math.max(...at.map((p) => (1 + p.x) / 2)),
  };
}

for (const [name, size] of [["a person", [0.8, 2.6, 0.5]], ["a wide, deep creature", [2.4, 2.6, 2.2]]] as [string, [number, number, number]][]) {
  for (const [where, aspect, covered] of [
    ["a phone", 390 / 844, { top: 0.13, bottom: 0.16 }],
    ["a desktop", 1440 / 900, { top: 0.12, bottom: 0.1 }],
    ["split screen, no message box", 700 / 900, { top: 0.12, bottom: 0 }],
  ] as const) {
    it(`Full keeps ${name}'s head and feet clear of the bars on ${where}`, () => {
      const full = clearOfBars(presetsFor(size, aspect)[0], covered);
      const box = drawn(full, size, aspect);
      assert.ok(box.top > covered.top, `head at ${box.top}`);
      assert.ok(box.bottom < 1 - covered.bottom, `feet at ${box.bottom}`);
      assert.ok(box.left > 0 && box.right < 1, `sides at ${box.left}, ${box.right}`);
    });
  }
}

// Pose keeps the direction the camera came from, so a deep creature is tried from the side too.
for (const [name, size] of [["a person", [0.8, 2.6, 0.5]], ["a wide, deep creature", [2.4, 2.6, 2.2]]] as [string, [number, number, number]][]) {
  for (const [from, toCam] of [["the front", new THREE.Vector3(0, 0, 1)], ["an angle", new THREE.Vector3(1, 0, 1).normalize()], ["the side", new THREE.Vector3(1, 0, 0)]] as const) {
    for (const [where, aspect, covered, apart] of [
      ["a phone", 390 / 844, { top: 0.146, bottom: 0.37 }, 0],
      ["a desktop with both figures", 1440 / 900, { top: 0.12, bottom: 0.2 }, 3],
    ] as const) {
      it(`Pose keeps ${name}'s head and feet clear of the bars from ${from} on ${where}`, () => {
        const { body } = presetsFor(size, aspect)[0];
        assert.ok(body);
        const side = new THREE.Vector3(0, 1, 0).cross(toCam).multiplyScalar(apart);
        const view = poseBodyView({ body, toCam, centre: side.clone().multiplyScalar(0.5), reach: 0.5, apart, fov: FOV, aspect, covered });
        for (const at of apart ? [new THREE.Vector3(), side] : [side]) {
          const moved = { ...view, pos: new THREE.Vector3(...view.pos).sub(at).toArray(), tgt: new THREE.Vector3(...view.tgt).sub(at).toArray() };
          const box = drawn({ id: "pose", name: "", ...moved }, size, aspect);
          assert.ok(box.top > covered.top, `head at ${box.top}`);
          assert.ok(box.bottom < 1 - covered.bottom, `feet at ${box.bottom}`);
          assert.ok(box.left > 0 && box.right < 1, `sides at ${box.left}, ${box.right}`);
        }
      });
    }
  }
}

it("only Full moves: Upper, Face, a saved angle and the user's own view stay as they are", () => {
  const [, upper, face] = presetsFor([0.8, 2.6, 0.5], 1.6);
  const saved: Preset = { id: "cam-1", name: "Full Body", pos: [0, 1, 5], tgt: [0, 1, 0] };
  for (const view of [upper, face, saved, ownView([1, 2, 3], [0, 1, 0])]) {
    assert.equal(clearOfBars(view, { top: 0.2, bottom: 0.2 }), view);
  }
});
