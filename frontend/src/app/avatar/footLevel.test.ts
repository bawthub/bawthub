import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { applyFootLevel, heelBallPitch, measureDrawnFeet, type FootSample } from "./footLevel";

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
  it("a level sole measures ~0, and curling toe tips don't count as the ball", () => {
    assert.ok(Math.abs(heelBallPitch(sole(0.002, 0.002))!) < 1e-3);
  });

  it("a raised heel measures positive, a raised ball negative", () => {
    assert.ok(heelBallPitch(sole(0.045, 0.003))! > 0.2);
    assert.ok(heelBallPitch(sole(0.003, 0.03))! < 0);
  });

  it("too few points or too short a foot gives no reading", () => {
    assert.equal(heelBallPitch([]), null);
    assert.equal(heelBallPitch(Array.from({ length: 20 }, (_, i) => ({ s: i * 0.001, y: 0 }))), null);
  });
});

describe("levelling a drawn foot", () => {
  type Name = "left" | "right";
  /** Faces +z; each foot bone carries its sole, with the ankle 10 cm above the ball. */
  function rig() {
    const scene = new THREE.Scene();
    const node = (x: number, y: number) => { const o = new THREE.Object3D(); o.position.set(x, y, 0); scene.add(o); return o; };
    const nodes: Record<string, THREE.Object3D> = {
      leftUpperLeg: node(0.1, 0.9), rightUpperLeg: node(-0.1, 0.9), leftFoot: node(0.1, 0.1), rightFoot: node(-0.1, 0.1),
    };
    // A real rig's bones are not aligned with the world at rest.
    nodes.leftFoot.rotation.set(0.7, 0.2, -0.3);
    nodes.rightFoot.rotation.set(0.7, -0.2, 0.3);
    const rest = Object.values(nodes).map((o) => [o, o.position.clone(), o.quaternion.clone()] as const);
    const soles = {} as Record<Name, THREE.Mesh>;
    for (const side of ["left", "right"] as const) {
      soles[side] = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
      nodes[`${side}Foot`].add(soles[side]);
    }
    const restQ = { left: nodes.leftFoot.quaternion.clone(), right: nodes.rightFoot.quaternion.clone() };
    const humanoid = {
      humanBones: Object.fromEntries(Object.entries(nodes).map(([k, n]) => [k, { node: n }])),
      getRawBoneNode: (n: string) => nodes[n] ?? null,
      resetRawPose: () => { for (const [o, p, q] of rest) { o.position.copy(p); o.quaternion.copy(q); } },
    };
    const vrm = { scene, humanoid } as unknown as VRM;
    /** Give both feet a sole whose heel is `heel` m above the ball at rest. */
    const shoes = (heel: number) => {
      for (const side of ["left", "right"] as const) {
        const inv = restQ[side].clone().invert();
        const pts = sole(heel, 0).flatMap(({ s, y }) => new THREE.Vector3(0, y - 0.1, s).applyQuaternion(inv).toArray());
        soles[side].geometry.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
      }
    };
    /** The animation's pose this frame: toes `down` (radians), turned `out`, ankle lifted `lift` m, rolled sideways. */
    const pose = (side: Name, down: number, lift = 0, out = 0, roll = 0) => {
      const f = nodes[`${side}Foot`];
      f.position.y = 0.1 + lift;
      f.quaternion.setFromEuler(new THREE.Euler(down, out, roll, "YXZ")).multiply(restQ[side]);
    };
    /** Heel minus ball height of the drawn sole (m), as rendered now. */
    const heelUp = (side: Name) => {
      scene.updateMatrixWorld(true);
      const g = soles[side].geometry.attributes.position;
      const y = (i: number) => new THREE.Vector3().fromBufferAttribute(g, i).applyMatrix4(soles[side].matrixWorld).y;
      return y(12) - y(68); // on the two pads
    };
    return { scene, vrm, shoes, pose, heelUp, nodes, restQ };
  }

  it("a tilt in the pose while measuring is not carried into later poses", () => {
    for (const down of [0.3, -0.2, 0.5]) {
      const { scene, vrm, shoes, pose, heelUp } = rig();
      shoes(0);
      pose("left", down); pose("right", 0);
      assert.ok(Math.abs(measureDrawnFeet(scene, vrm).boneHeight! - 0.1) < 1e-3, "stands at its ankle height in any pose");
      pose("left", 0); pose("right", 0);
      applyFootLevel(vrm);
      assert.ok(Math.abs(heelUp("left")) < 0.002, `measured at ${down}: heel off by ${heelUp("left")}`);
      assert.ok(Math.abs(heelUp("right")) < 0.002);
    }
  });

  it("an idle that holds the heels up stands level, whichever way the feet turn out", () => {
    const { scene, vrm, shoes, pose, heelUp, nodes, restQ } = rig();
    shoes(0);
    measureDrawnFeet(scene, vrm);
    pose("left", 0.3, 0, 0.9, 0.15); pose("right", 0.3, 0, -0.4);
    applyFootLevel(vrm);
    const across = new THREE.Vector3(1, 0, 0).applyQuaternion(restQ.left.clone().invert()).applyQuaternion(nodes.leftFoot.quaternion);
    assert.ok(Math.abs(across.y) < 1e-3, "flat side to side too");
    assert.ok(Math.abs(heelUp("left")) < 0.002, `${heelUp("left")}`);
    assert.ok(Math.abs(heelUp("right")) < 0.002, `${heelUp("right")}`);
  });

  it("a foot shaped for heels is levelled, and stands as it was once a heel is under it", () => {
    const { scene, vrm, shoes, pose, heelUp } = rig();
    shoes(0.06);
    pose("left", 0.2); pose("right", 0, 0.15);
    measureDrawnFeet(scene, vrm);
    for (const side of ["left", "right"] as const) pose(side, 0);
    assert.ok(heelUp("left") > 0.05);
    applyFootLevel(vrm);
    // Both feet, though the right one was in the air when measured.
    assert.ok(Math.abs(heelUp("left")) < 0.004, `${heelUp("left")}`);
    assert.ok(Math.abs(heelUp("right")) < 0.004, `${heelUp("right")}`);

    shoes(0);
    measureDrawnFeet(scene, vrm);
    for (const side of ["left", "right"] as const) pose(side, 0);
    applyFootLevel(vrm);
    assert.ok(Math.abs(heelUp("left")) < 0.002);
  });

  it("a lifted foot and a deliberate tiptoe move as animated", () => {
    const { scene, vrm, shoes, pose, nodes } = rig();
    shoes(0);
    measureDrawnFeet(scene, vrm);
    pose("left", 0.3, 0.1); pose("right", 0.75);
    const before = [nodes.leftFoot.quaternion.clone(), nodes.rightFoot.quaternion.clone()];
    applyFootLevel(vrm);
    assert.ok(nodes.leftFoot.quaternion.angleTo(before[0]) < 1e-3);
    assert.ok(nodes.rightFoot.quaternion.angleTo(before[1]) < 0.01);
  });

  it("measuring leaves the pose as it found it", () => {
    const { scene, vrm, shoes, pose, nodes } = rig();
    shoes(0.03);
    pose("left", 0.3, 0.02, 0.4); pose("right", 0);
    const q = nodes.leftFoot.quaternion.clone(), y = nodes.leftFoot.position.y;
    measureDrawnFeet(scene, vrm);
    assert.ok(nodes.leftFoot.quaternion.angleTo(q) < 1e-6);
    assert.equal(nodes.leftFoot.position.y, y);
  });
});
