import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { footLevelPending, footLevelState, heelBallPitch, invalidateFootLevel, measureDrawnFeet, type FootSample } from "./footLevel";

/** A sole 24 cm long from s=-0.06, heel at `heel` m and ball at `ball` m, toes curling up. */
function sole(heel: number, ball: number): FootSample[] {
  const out: FootSample[] = [];
  for (let i = 0; i <= 48; i++) {
    const s = -0.06 + (0.24 * i) / 48, u = i / 48;
    // Flat heel pad, arch blending to a flat ball pad (60–85%), then toes curling up.
    const y = u <= 0.25 ? heel : u < 0.6 ? heel + ((ball - heel) * (u - 0.25)) / 0.35 : u <= 0.85 ? ball : ball + (u - 0.85) * 0.1;
    out.push({ s, y }, { s, y: y + 0.02 });
  }
  return out;
}

describe("heelBallPitch", () => {
  it("a level sole measures ~0", () => {
    assert.ok(Math.abs(heelBallPitch(sole(0.002, 0.002))!.pitch) < 1e-3);
  });

  it("a raised heel measures positive, a raised ball negative", () => {
    const up = heelBallPitch(sole(0.045, 0.003))!;
    assert.ok(up.pitch > 0.2, `pitch ${up.pitch}`);
    assert.equal(up.heel, 0.045);
    assert.equal(up.ball, 0.003);
    assert.ok(heelBallPitch(sole(0.003, 0.03))!.pitch < 0);
  });

  it("curling toe tips don't count as the ball", () => {
    const r = heelBallPitch(sole(0.002, 0.002))!;
    assert.equal(r.ball, 0.002);
  });

  it("too few points or too short a foot gives no reading", () => {
    assert.equal(heelBallPitch([]), null);
    assert.equal(heelBallPitch(Array.from({ length: 20 }, (_, i) => ({ s: i * 0.001, y: 0 }))), null);
  });
});

describe("measureDrawnFeet across a look change", () => {
  // Hips 20 cm apart on x (model faces +z); each foot drawn as a sole mesh under its bone.
  function rig() {
    const scene = new THREE.Scene();
    const bone = (x: number, y: number) => { const o = new THREE.Object3D(); o.position.set(x, y, 0); scene.add(o); return o; };
    const nodes: Record<string, THREE.Object3D> = {
      leftUpperLeg: bone(0.1, 0.9), rightUpperLeg: bone(-0.1, 0.9), leftFoot: bone(0.1, 0.1), rightFoot: bone(-0.1, 0.1),
    };
    const soles: Record<string, THREE.Mesh> = {};
    for (const side of ["left", "right"]) {
      const m = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
      scene.add(m); soles[side] = m;
    }
    const vrm = { humanoid: { getRawBoneNode: (n: string) => nodes[n] ?? null } } as unknown as VRM;
    /** Draw `side`'s sole with its heel raised by `heel` m, lifted `lift` m with its bone. */
    const draw = (side: "left" | "right", heel: number, lift = 0) => {
      const x = side === "left" ? 0.1 : -0.1;
      nodes[`${side}Foot`].position.y = 0.1 + lift;
      const pts: number[] = [];
      for (const { s, y } of sole(heel, 0)) pts.push(x, y + lift, s);
      soles[side].geometry.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    };
    return { scene, vrm, draw };
  }

  it("a foot lifted through the measurement is re-measured on landing, not given the old look's pitch", () => {
    const { scene, vrm, draw } = rig();
    draw("left", 0.06); draw("right", 0.06);
    measureDrawnFeet(scene, vrm);
    assert.ok(footLevelState(vrm)!.pitch.right > 0.1, "raised heels → toes-up correction");

    // New shoes (flat soles) while the right foot is in the air.
    draw("left", 0); draw("right", 0, 0.15);
    invalidateFootLevel(vrm);
    measureDrawnFeet(scene, vrm);
    assert.equal(footLevelState(vrm)!.pitch.right, 0, "old look's pitch dropped for the lifted foot");
    assert.equal(footLevelPending(vrm), false, "nothing to measure while it is still lifted");

    // It lands: pending, measured, settled.
    draw("right", 0);
    assert.equal(footLevelPending(vrm), true);
    measureDrawnFeet(scene, vrm);
    assert.ok(Math.abs(footLevelState(vrm)!.pitch.right) < 0.01);
    assert.equal(footLevelPending(vrm), false);
  });

  it("a foot lifted through the very first measurement is measured when it lands", () => {
    const { scene, vrm, draw } = rig();
    draw("left", 0.06); draw("right", 0.06, 0.15);
    measureDrawnFeet(scene, vrm);
    assert.equal(footLevelState(vrm)!.pitch.right, 0);
    assert.equal(footLevelPending(vrm), false);
    draw("right", 0.06);
    assert.equal(footLevelPending(vrm), true);
    measureDrawnFeet(scene, vrm);
    assert.ok(footLevelState(vrm)!.pitch.right > 0.1);
    assert.equal(footLevelPending(vrm), false);
  });
});
