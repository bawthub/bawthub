import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { RING_ACTIVE, RING_COLOR, ringMotions, styleRotateRings, type RingAxis } from "./poseRings";

/** A ring as three-stdlib draws it: a 1 px line around the joint. */
function ring(name: string, radius: number, arc: number) {
  const pts: number[] = [];
  for (let i = 0; i <= 64 * arc; i++) pts.push(0, Math.cos((i / 32) * Math.PI) * radius, Math.sin((i / 32) * Math.PI) * radius);
  const line = new THREE.Line(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial());
  line.name = name;
  return line;
}

/** A stand-in for three-stdlib's TransformControls in rotate mode, shaped
 *  like the parts poseRings reaches into (the package is drei's, not ours). */
function rig() {
  const rotate = new THREE.Object3D();
  rotate.add(ring("X", 1, 0.5), ring("Y", 1, 0.5), ring("Z", 1, 0.5), ring("E", 1.25, 1), ring("XYZE", 1, 1));
  const pickerRotate = new THREE.Object3D();
  for (const n of ["X", "Y", "Z", "E", "XYZE"]) {
    const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.1, 4, 24));
    m.name = n;
    pickerRotate.add(m);
  }
  const gizmo = { gizmo: { rotate }, picker: { rotate: pickerRotate }, updateMatrixWorld: () => {} };
  let axis: string | null = null;
  const controls = Object.assign(new THREE.EventDispatcher(), { gizmo, dragging: false }) as unknown as THREE.EventDispatcher & { gizmo: typeof gizmo; axis: string | null };
  Object.defineProperty(controls, "axis", {
    get: () => axis,
    set: (v: string | null) => { axis = v; (controls as THREE.EventDispatcher<{ "axis-changed": { value: string | null } }>).dispatchEvent({ type: "axis-changed", value: v }); gizmo.updateMatrixWorld(); },
  });
  return { controls, gizmo: controls.gizmo };
}

test("rings become solid tubes with a thicker grab band, and the hovered ring lights", () => {
  const { controls, gizmo } = rig();
  const seen: (RingAxis | null)[] = [];
  const undo = styleRotateRings(controls, (a) => seen.push(a));

  const rings = gizmo.gizmo.rotate.children;
  assert.ok(rings.every((c) => !(c instanceof THREE.Line)), "no 1 px lines left");
  for (const axis of ["X", "Y", "Z", "E", "XYZE"]) assert.ok(rings.some((c) => c.name === axis && c instanceof THREE.Mesh), axis);
  const band = gizmo.picker.rotate.children.find((c) => c.name === "X") as THREE.Mesh;
  assert.equal((band.geometry as THREE.TorusGeometry).parameters.tube, 0.17);

  controls.gizmo.updateMatrixWorld();
  const tube = (name: string) => (rings.find((c) => c.name === name && (c as THREE.Mesh).geometry instanceof THREE.TubeGeometry) as THREE.Mesh).material as THREE.MeshBasicMaterial;
  assert.equal(`#${tube("X").color.getHexString()}`, RING_COLOR.X);
  assert.equal(tube("X").opacity, 1);

  controls.axis = "Y";
  controls.gizmo.updateMatrixWorld();
  assert.equal(`#${tube("Y").color.getHexString()}`, RING_ACTIVE);
  assert.equal(`#${tube("X").color.getHexString()}`, RING_COLOR.X, "others keep their own color");
  assert.ok(tube("X").opacity < 1 && tube("X").opacity > 0.3);
  assert.deepEqual(seen, ["Y"]);

  undo();
  assert.equal(seen.at(-1), null);
});

test("each joint's rings get plain names", () => {
  assert.deepEqual(ringMotions("neck"), { X: "nod", Y: "turn", Z: "tilt", E: "spin facing you" });
  assert.equal(ringMotions("leftLowerArm").Y, "bend elbow");
  assert.equal(ringMotions("rightLowerLeg").X, "bend knee");
});
