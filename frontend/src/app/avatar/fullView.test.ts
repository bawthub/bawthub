import { it } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { clearOfBars, computeAutoPresets, coveredShare, framingView, poseBodyView } from "./constants";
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

/** Share of the canvas covered by the hint over the message box. */
const HINT = 0.07;
// TASK-4606: the canvas above an iPhone's keyboard, tried on each head shape.
for (const [name, size] of [["a person", [0.8, 2.6, 0.5]], ["a wide, deep creature", [2.4, 2.6, 2.2]]] as [string, [number, number, number]][]) {
  for (const [where, aspect, covered, sameSize] of [
    ["upright", 402 / 416, { top: 0.25, bottom: 0.21 }, true],
    ["short and upright", 466 / 306, { top: 0.31, bottom: 0.31 }, false],
  ] as const) {
    it(`Upper keeps ${name}'s head between the bars while typing, ${where}`, () => {
      const upper = presetsFor(size, aspect)[1];
      const { head } = upper;
      assert.ok(head);
      const view = clearOfBars(upper, covered, HINT);
      const camera = new THREE.PerspectiveCamera(FOV, aspect, 0.01, 100);
      camera.position.set(...view.pos);
      camera.updateMatrixWorld();
      const at = (y: number) => (1 - new THREE.Vector3(0, y, head.frontZ).project(camera).y) / 2;
      assert.ok(at(head.crown) > covered.top && at(head.crown) < covered.top + 0.05, `crown at ${at(head.crown)}`);
      assert.ok(at(head.chin) < 1 - covered.bottom - HINT, `chin at ${at(head.chin)}`);
      assert.equal(view.pos[2] === upper.pos[2], sameSize, "smaller only when the room is too short");
      // The camera stays level, and closing the keyboard gives the usual view back.
      assert.equal(view.pos[1], view.tgt[1]);
      assert.equal(clearOfBars(upper, covered), upper);
    });
  }
}

// TASK-4212: the clip bar turned on over the model, on a phone.
for (const [name, size] of [["a person", [0.8, 2.6, 0.5]], ["a wide, deep creature", [2.4, 2.6, 2.2]]] as [string, [number, number, number]][]) {
  for (const [width, height] of [[390, 844], [360, 780]]) {
    it(`Upper keeps ${name}'s head below the clip bar at ${width}, and only while it is there`, () => {
      const upper = presetsFor(size, width / height)[1];
      const { head } = upper;
      assert.ok(head);
      const px = { height, toolbar: 134, box: 95, typing: false };
      const withBar = coveredShare({ ...px, clipBar: 249 });
      const view = clearOfBars(upper, withBar, withBar.hint);
      const camera = new THREE.PerspectiveCamera(FOV, width / height, 0.01, 100);
      camera.position.set(...view.pos);
      camera.updateMatrixWorld();
      const at = (y: number) => ((1 - new THREE.Vector3(0, y, head.frontZ).project(camera).y) / 2) * height;
      assert.ok(at(head.crown) > 249, `crown at ${at(head.crown)}`);
      assert.ok(at(head.chin) < height - 95, `chin at ${at(head.chin)}`);
      const without = coveredShare({ ...px, clipBar: 0 });
      assert.equal(clearOfBars(upper, without, without.hint), upper);
    });
  }
}

// TASK-5009: the conversation sheet open on a phone, over the lower 62% of the page.
for (const [name, size] of [["a person", [0.8, 2.6, 0.5]], ["a wide, deep creature", [2.4, 2.6, 2.2]]] as [string, [number, number, number]][]) {
  for (const [width, height] of [[390, 844], [360, 640]]) {
    it(`Full, Upper and Face keep ${name}'s face above the conversation sheet at ${width}, and only while it is open`, () => {
      const px = { height, toolbar: 134, clipBar: 0, box: 95, typing: false };
      const open = coveredShare({ ...px, sheet: height * 0.62 });
      const closed = coveredShare(px);
      const presets = presetsFor(size, width / height);
      const head = presets[1].head!;
      const tall = presets.map((preset) => {
        const view = clearOfBars(preset, open, open.hint);
        const camera = new THREE.PerspectiveCamera(FOV, width / height, 0.01, 100);
        camera.position.set(...view.pos);
        camera.updateMatrixWorld();
        const at = (y: number) => (1 - new THREE.Vector3(0, y, head.frontZ).project(camera).y) / 2;
        // A phone this short leaves almost no gap, so only the order of the three is checked there.
        if (height > 700) {
          assert.ok(at(head.crown) > open.top, `${preset.name} crown at ${at(head.crown)}`);
          assert.ok(at(head.chin) < 1 - open.bottom, `${preset.name} chin at ${at(head.chin)}`);
        }
        assert.equal(view.pos[1], view.tgt[1], "level");
        return at(head.chin) - at(head.crown);
      });
      assert.ok(tall[0] < tall[1] && tall[1] < tall[2], `closer from Full to Upper to Face: ${tall}`);
      assert.equal(clearOfBars(presets[1], closed, closed.hint), presets[1]);
      assert.equal(clearOfBars(presets[2], closed, closed.hint), presets[2]);
    });
  }
}

it("a saved Full, Upper or Face gives way to the automatic one only above the conversation sheet", () => {
  const auto = presetsFor([0.8, 2.6, 0.5], 390 / 844);
  const px = { height: 844, toolbar: 134, clipBar: 0, box: 95, typing: false };
  const [closed, open] = [coveredShare(px), coveredShare({ ...px, sheet: 523 })];
  for (const preset of auto) {
    const saved: Preset = { id: "cam-1", name: ` ${preset.name.toUpperCase()}`, pos: [1, 2, 3], tgt: [0, 1, 0] };
    assert.equal(framingView(saved, auto, closed), saved);
    assert.deepEqual(framingView(saved, auto, open), framingView(preset, auto, open));
  }
  for (const own of [ownView([1, 2, 3], [0, 1, 0]), { id: "cam-2", name: "Side", pos: [3, 1, 0], tgt: [0, 1, 0] } as Preset]) {
    assert.equal(framingView(own, auto, open), own);
  }
});

it("Upper stays put while typing when nothing covers her head", () => {
  const upper = presetsFor([0.8, 2.6, 0.5], 1)[1];
  assert.equal(clearOfBars(upper, { top: 0, bottom: 0.2 }, HINT), upper);
});

it("only Full moves: Upper, Face, a saved angle and the user's own view stay as they are", () => {
  const [, upper, face] = presetsFor([0.8, 2.6, 0.5], 1.6);
  const saved: Preset = { id: "cam-1", name: "Full Body", pos: [0, 1, 5], tgt: [0, 1, 0] };
  for (const view of [upper, face, saved, ownView([1, 2, 3], [0, 1, 0])]) {
    assert.equal(clearOfBars(view, { top: 0.2, bottom: 0.2 }), view);
  }
  // While typing, only automatic Upper joins it.
  for (const view of [face, saved, ownView([1, 2, 3], [0, 1, 0])]) {
    assert.equal(clearOfBars(view, { top: 0.2, bottom: 0.2 }, HINT), view);
  }
});
