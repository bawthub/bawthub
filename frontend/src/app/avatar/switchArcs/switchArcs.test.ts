import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { ARCS_TIME, arcsBox, arcsPose, fadeTo } from "./arcsMotion";
import { measureHead } from "./measureHead";

test("the light and then the name come in, stay and go", () => {
  assert.deepEqual([arcsPose(0, false).light, arcsPose(0, false).name], [0, 0]);
  const early = arcsPose(0.2, false);
  assert.ok(early.light > early.name && early.scaleX < 1 && early.below > 0);
  assert.deepEqual(arcsPose(2, false), { light: 1, scaleX: 1, scaleY: 1, name: 1, below: 0 });
  assert.deepEqual([arcsPose(ARCS_TIME, false).light, arcsPose(ARCS_TIME, false).name], [0, 0]);
});

test("a quick second switch keeps the light on and brings its own name", () => {
  const p = arcsPose(0, false, 1);
  assert.deepEqual([p.light, p.scaleX, p.name], [1, 1, 0]);
});

test("reduced motion only fades", () => {
  for (let t = 0; t <= ARCS_TIME; t += 0.05) {
    const p = arcsPose(t, true);
    assert.deepEqual([p.scaleX, p.scaleY, p.below], [1, 1, 0]);
  }
});

test("the name rests below the face and above the message box, at every size and zoom", () => {
  for (const [width, height, coveredTop, coveredBottom] of [[1440, 900, 48, 110], [640, 800, 48, 110], [390, 844, 96, 130], [360, 480, 0, 0]]) {
    const view = { width, height, coveredTop, coveredBottom }, floor = height - coveredBottom;
    for (let tall = 40; tall < height * 1.5; tall += 20) for (const top of [-tall / 2, 0, coveredTop, height / 4]) for (const dip of [0, 0.35]) {
      const head = { x: width / 2, top, bottom: top + tall, width: tall, chin: top + tall * (1 + dip) };
      const b = arcsBox(head, view);
      assert.ok(b.nameY <= floor - 34, "above the message box");
      if (head.bottom + 68 <= floor) assert.ok(b.nameY >= head.bottom + 34, "off the face");
      if (head.chin + 71 <= floor) assert.ok(b.nameY >= head.chin + 37, "clear of a lowered chin");
      assert.equal(b.nameFits, b.nameY - 34 >= head.chin, "shown only when it covers no face");
      if (head.chin + 71 <= floor) assert.ok(b.nameFits, "shown when there is room");
      assert.ok(b.top >= coveredTop && b.height >= 0, "below the top bar");
      assert.ok(b.width <= width && (b.width >= Math.min(270, width * 0.985)));
    }
  }
});

test("a face too close to the message box leaves the name out and keeps the arcs", () => {
  const view = { width: 1440, height: 900, coveredTop: 48, coveredBottom: 110 };
  const at = (chin: number) => arcsBox({ x: 720, top: 330, bottom: 740, width: 420, chin }, view);
  assert.equal(at(770).nameFits, false);
  assert.ok(at(770).height > 0 && at(770).width > 0);
  assert.equal(at(700).nameFits, true);
});

test("a fade runs both ways and stops where it is going", () => {
  assert.equal(fadeTo(1, 0, 0.14), 0.5);
  assert.equal(fadeTo(0.9, 1, 0.14), 1);
  assert.equal(fadeTo(0, 0, 0.1), 0);
});

test("the head is measured from what rides on it and shows, whichever way she faces", () => {
  const model = new THREE.Group(), neck = new THREE.Bone(), head = new THREE.Bone(), hand = new THREE.Bone(), lock = new THREE.Bone();
  neck.add(head, hand);
  head.add(lock);
  head.position.y = 1.5;
  hand.position.set(0.5, 1, 0);
  model.add(neck);
  model.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([neck, head, hand, lock]);
  const skinned = (w: number, h: number, d: number, at: THREE.Vector3, bone: number) => {
    const g = new THREE.BoxGeometry(w, h, d, 6, 6, 6).translate(at.x, at.y, at.z);
    const n = g.getAttribute("position").count;
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(Array.from({ length: n * 4 }, (_, i) => (i % 4 ? 0 : bone)), 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => (i % 4 ? 0 : 1)), 4));
    const m = new THREE.SkinnedMesh(g, new THREE.MeshBasicMaterial());
    model.add(m);
    m.bind(skeleton, new THREE.Matrix4());
    return m;
  };
  const face = skinned(0.2, 0.26, 0.24, new THREE.Vector3(0, 1.65, 0), 1);
  skinned(0.1, 0.1, 0.1, new THREE.Vector3(0.5, 1, 0), 2);
  const hat = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.1, 0.4, 6, 6, 6), new THREE.MeshBasicMaterial());
  hat.position.y = 0.33;
  hat.visible = false;
  head.add(hat);

  assert.deepEqual(measureHead(model, head)!.chin, [], "no face, no chin");
  face.morphTargetInfluences = [0];
  const hair = skinned(0.05, 0.6, 0.05, new THREE.Vector3(0, 1.4, 0.1), 3); // hangs well below the chin
  hair.morphTargetInfluences = [0];
  const chin = measureHead(model, head)!.chin;
  assert.ok(chin.some((c) => Math.abs(c.y - 0.02) < 1e-3 && Math.abs(c.z - 0.12) < 1e-3), "the front of the jaw");
  assert.ok(chin.every((c) => c.y > 0.019), "hair isn't the chin");
  model.remove(hair);

  const bare = measureHead(model, head)!;
  assert.ok(Math.abs(bare.hw - 0.1) < 1e-3 && Math.abs(bare.hd - 0.12) < 1e-3);
  hand.position.set(0, 2.5, 0); // a raised hand
  head.rotation.y = 0.8;
  const turned = measureHead(model, head)!;
  assert.ok(Math.abs(turned.hw - bare.hw) < 1e-3 && Math.abs(turned.hh - bare.hh) < 1e-3);
  hat.visible = true;
  assert.ok(Math.abs(measureHead(model, head)!.hw - 0.2) < 1e-3);
});

