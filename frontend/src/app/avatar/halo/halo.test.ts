import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { FLIP, HOLD, IN, OUT, HaloClock, haloPose, nameRows } from "./haloMotion";
import { haloPalette, svgOf } from "./haloModel";
import { measureHead } from "./measureHead";

const DT = 1 / 60;
/** Run for `s` seconds; what was put on the band, and when. */
function run(c: HaloClock<string>, s: number) {
  const puts: string[] = [];
  for (let t = 0; t < s - 1e-9; t += DT) {
    const put = c.tick(DT);
    if (put) puts.push(put);
  }
  return puts;
}

test("a switch arrives, stays and leaves by itself", () => {
  const c = new HaloClock<string>();
  assert.equal(c.tick(DT), null);
  c.show("Ann", false);
  assert.deepEqual(run(c, IN + 0.1), ["Ann"]);
  assert.equal(c.kind, "hold");
  run(c, HOLD);
  assert.equal(c.kind, "out");
  run(c, OUT);
  assert.equal(c.kind, "off");
});

test("switching again turns the same halo over, and quick picks land on the last one", () => {
  const c = new HaloClock<string>();
  c.show("Ann", false);
  run(c, 2);
  c.show("Bob", false);
  assert.equal(c.kind, "flip");
  run(c, FLIP / 4);
  const before = c.t;
  c.show("Cid", false);
  assert.equal(c.t, before, "the turn goes on instead of starting over");
  assert.deepEqual(run(c, 1.2), ["Cid"]);
  assert.equal(c.kind, "hold");
  assert.ok(c.t < 0.7, "and it stays its full time from here");
});

test("a slow frame can't skip the swap or the entrance", () => {
  const c = new HaloClock<string>();
  c.show("Ann", false);
  assert.equal(c.tick(5), "Ann");
  assert.equal(c.kind, "in");
  run(c, 2);
  c.show("Bob", false);
  assert.equal(c.tick(5), "Bob");
  assert.equal(c.kind, "flip");
});

test("the band is never seen to jump", () => {
  const c = new HaloClock<string>();
  let time = 0;
  c.show("Ann", false);
  c.tick(DT);
  let last = haloPose(c, time);
  for (let i = 0; i < 60 * 12; i++) {
    if (i === 120) c.show("Bob", false);
    const swapped = c.tick(DT) !== null;
    const p = haloPose(c, (time += DT));
    if (c.kind === "off") break;
    // Half a turn away, where the old name leaves and the new one comes in.
    const turn = Math.abs(p.spin - last.spin) - (swapped ? Math.PI * 2 : 0);
    assert.ok(Math.abs(turn) < 0.75, `spin at ${c.kind} ${c.t}`);
    assert.ok(Math.abs(p.up - last.up) < 26 && Math.abs(p.scale - last.scale) < 0.12, `place at ${c.kind} ${c.t}`);
    assert.ok(Math.abs(p.gaze - last.gaze) < 0.12, `gaze at ${c.kind} ${c.t}`);
    last = p;
  }
  assert.equal(c.kind, "off");
});

test("reduced motion only fades", () => {
  const c = new HaloClock<string>();
  c.show("Ann", true);
  const rest = haloPose({ kind: "hold", t: 9, still: true }, 0);
  for (let i = 0; i < 60 * 8; i++) {
    if (i === 120) { c.show("Bob", true); assert.equal(c.kind, "in"); }
    c.tick(DT);
    const p = haloPose(c, i * DT);
    assert.deepEqual([p.spin, p.tilt, p.scale, p.up, p.dip, p.gaze], [rest.spin, rest.tilt, rest.scale, rest.up, rest.dip, 0]);
  }
  assert.equal(c.kind, "off");
});

test("names: one line, two at a break, smaller, then cut short", () => {
  const width = (s: string, z: number) => s.length * z * 0.6;
  assert.deepEqual(nameRows("Ann", 25, 91, width), [{ text: "Ann", size: 25 }]);
  assert.deepEqual(nameRows("Outside agent", 25, 91, width).map((r) => r.text), ["Outside", "agent"]);
  assert.deepEqual(nameRows("night-watch", 25, 91, width).map((r) => r.text), ["night-", "watch"]);
  for (const name of ["Bartholomew", "Extraordinarily Longwinded", "Wolfeschlegelsteinhausen", "  "]) {
    for (const r of nameRows(name, 25, 91, width)) assert.ok(r.text && width(r.text, r.size) <= 91 * 1.021, `${name}: ${r.text}`);
  }
});

test("the head is measured from what rides on it and shows, whichever way she faces", () => {
  const model = new THREE.Group(), neck = new THREE.Bone(), head = new THREE.Bone(), hand = new THREE.Bone();
  neck.add(head, hand);
  head.position.y = 1.5;
  hand.position.set(0.5, 1, 0);
  model.add(neck);
  model.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([neck, head, hand]);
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
  skinned(0.2, 0.26, 0.24, new THREE.Vector3(0, 1.65, 0), 1);
  skinned(0.1, 0.1, 0.1, new THREE.Vector3(0.5, 1, 0), 2);
  const hat = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.1, 0.4, 6, 6, 6), new THREE.MeshBasicMaterial());
  hat.position.y = 0.33;
  hat.visible = false;
  head.add(hat);

  const bare = measureHead(model, head)!;
  assert.ok(Math.abs(bare.hw - 0.1) < 1e-3 && Math.abs(bare.hd - 0.12) < 1e-3);
  hand.position.set(0, 2.5, 0); // a raised hand
  head.rotation.y = 0.8;
  const turned = measureHead(model, head)!;
  assert.ok(Math.abs(turned.hw - bare.hw) < 1e-3 && Math.abs(turned.hh - bare.hh) < 1e-3);
  hat.visible = true;
  assert.ok(Math.abs(measureHead(model, head)!.hw - 0.2) < 1e-3);
});

test("the bot's own colour and drawing are used", () => {
  const hsl = { h: 0, s: 1, l: 0 };
  haloPalette("#808080").accent.getHSL(hsl);
  assert.ok(hsl.s < 0.01, "grey stays grey");
  assert.match(svgOf(`data:image/svg+xml,${encodeURIComponent("<svg/>")}`)!, /^<svg/);
  assert.match(svgOf(`data:image/svg+xml;base64,${btoa("<svg/>")}`)!, /^<svg/);
  assert.equal(svgOf("/pictures/a.png"), null);
});
