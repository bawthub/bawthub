import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { EDGE, FLIP, HOLD, IN, OUT, HaloClock, aboveHead, arrowLow, bandTop, clearOfBar, haloPose, limitFor, makeRoom, nameRows, overEyes, underControls } from "./haloMotion";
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

test("under a toolbar the whole band, picture included, stays just below it", () => {
  const camera = new THREE.PerspectiveCamera(44, 1, 0.01, 1e5);
  const seen = new THREE.Vector3();
  for (const [height, limit, unit] of [[844, 289, 0.93], [470, 120, 0.75], [900, 380, 1.4]]) {
    const focal = height / 2 / Math.tan(THREE.MathUtils.degToRad(22)), r = 98;
    const y = bandTop(limit, r, unit, focal);
    const { tilt } = haloPose({ kind: "hold", t: 0, still: true }, 0);
    let top = -Infinity;
    for (let turn = 0; turn < 64; turn++) {
      seen.set(0, 24, r).applyAxisAngle(new THREE.Vector3(0, 1, 0), (turn / 32) * Math.PI)
        .applyAxisAngle(new THREE.Vector3(1, 0, 0), tilt).multiplyScalar(unit);
      seen.y += y;
      seen.z -= focal;
      top = Math.max(top, (seen.applyMatrix4(camera.projectionMatrix).y * height) / 2);
    }
    assert.ok(top < limit + 3 && top > limit - 12, `${height}: ${top} against ${limit}`);
  }
});

test("it stays under the controls the whole time it moves, wherever it rests", () => {
  const seen = new THREE.Vector3(), X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);
  const r = 98;
  for (const [height, limit, unit] of [[844, 289, 0.93], [470, 120, 0.75], [900, 380, 1.4]]) {
    const focal = height / 2 / Math.tan(THREE.MathUtils.degToRad(22)), grown = Math.max(1, unit);
    for (const below of [0, 20, 90, 300]) {
      const rest = bandTop(limit, r, unit, focal) - below;
      let top = -Infinity;
      for (const [kind, long] of [["in", IN], ["hold", HOLD], ["flip", FLIP + 0.3], ["out", OUT]] as const) {
        for (let t = 0; t < long; t += DT) {
          const p = underControls(haloPose({ kind, t, still: false }, t), rest, grown, limit, r, unit, focal);
          for (let turn = 0; turn < 32; turn++) {
            seen.set(0, 24, r).applyAxisAngle(Y, (turn / 16) * Math.PI).applyAxisAngle(X, p.tilt).multiplyScalar(unit * p.scale);
            top = Math.max(top, ((seen.y + rest + p.up * grown) * focal) / (focal - seen.z));
          }
        }
      }
      // A few pixels for the resting sway; the picture itself has a rim to spare.
      assert.ok(top < limit + 5, `${height}, ${below} below: ${top} against ${limit}`);
    }
  }
});

test("the arrow goes only where it would reach the eyes", () => {
  // Measured on the page: where the band rests, its radius and size, the
  // camera, and the head's middle and half sizes.
  for (const [where, tucked, y, r, unit, focal, headY, hh, hd] of [
    ["phone, Full", false, 275, 98, 0.93, 1044.5, 224, 52.1, 58.4],
    ["phone, Full, a big creature", false, 210.4, 166, 0.93, 1044.5, 129.1, 82.9, 85],
    ["phone, Upper", false, 288.1, 166, 0.93, 1044.5, 180.4, 110.7, 124],
    ["keyboard up, Full", true, 114.9, 98, 0.746, 581.6, 93.2, 22.2, 24.9],
    ["keyboard up, Upper", true, 117, 122.6, 0.746, 581.6, 99.7, 61.6, 69.1],
    ["keyboard up, Face", false, 74.3, 205.5, 0.746, 581.6, -30, 106.4, 119.3],
    ["browser, Upper", false, 302.3, 122.7, 1.43, 1113.8, 186.4, 119.5, 133.9],
  ] as const) assert.equal(overEyes(y, arrowLow(-40), r, unit, focal, { y: headY, hh, hd }), tucked, where);
});

test("a floating bar never hides the picture or name", () => {
  // The idle-clip bar at 1024x768, 8 to 548 px across and 105 to 165 down.
  const at = (w: number, h: number) => ({ left: 8 - w / 2, right: 548 - w / 2, top: h / 2 - 105, bottom: h / 2 - 165 });
  const small = { x: 0, y: 194, hw: 51, hh: 45.5, hd: 51 }, big = { x: 0, y: 151.8, hw: 113.1, hh: 100.9, hd: 113.1 };
  assert.deepEqual(clearOfBar(at(1024, 768), 0, 245.7, 70, 470, 122.9, 1.22, 950.4, big), { limit: 217 }, "under it, above her eyes");
  const beside = clearOfBar(at(1024, 768), 0, 238.6, 70, 470, 98, 1.22, 950.4, small);
  assert.ok(beside?.x !== undefined && beside.limit === undefined && beside.x > 36 + 70 * 1.22, "beside it when her eyes are right there");
  // 820x900: the band's whole rim goes between her head and the bot bar, on the side she leaves free.
  const at820 = (headX: number) => clearOfBar(at(820, 900), headX, 279, 70, 368, 98, 1.43, 1113.8, { x: headX, y: 227, hw: 60, hh: 53, hd: 60 });
  for (const [headX, side] of [[-30, 1], [30, -1]] as const) {
    const past = at820(headX);
    assert.ok(past?.x !== undefined && past.limit === 283, "under it and beside her when there's no room beside the bar");
    const rim = 98 * 1.43;
    assert.ok(side * (past.x - headX) - rim > 60, "clear of her head");
    assert.ok(Math.abs(past.x) + rim < 368, "and of the bot bar");
  }
  assert.deepEqual(clearOfBar(at(1024, 768), 0, 238.6, 70, 200, 98, 1.22, 950.4, small), { limit: 217 }, "under it when there's no room beside");
  assert.equal(clearOfBar(at(1440, 900), 0, 302.3, 70, 678, 122.7, 1.43, 1113.8, { x: 0, y: 186.4, hw: 133.9, hh: 119.5, hd: 133.9 }), null, "a bar over only bare rim");
  assert.equal(clearOfBar(at(1024, 768), 0, 60, 70, 470, 122.9, 1.22, 950.4, big), null, "a band well below it");
});

test("the band and its arrow rest clear of her hair, whatever her size", () => {
  const { tilt } = haloPose({ kind: "hold", t: 0, still: true }, 0);
  for (const [unit, r, y, hh, hd] of [[1.26, 98, 180, 90, 95], [0.72, 98, 60, 45, 50], [1.26, 160, 120, 160, 170], [1.26, 98, -40, 60, 60]]) {
    const focal = 1300 * unit, low = arrowLow(-40);
    const rest = aboveHead(low, r, unit, focal, { y, hh, hd });
    const p = new THREE.Vector3(0, low, r).applyAxisAngle(new THREE.Vector3(1, 0, 0), tilt).multiplyScalar(unit);
    const seen = ((p.y + rest) * focal) / (focal - p.z);
    const hair = ((y + hh) * focal) / (focal - hd * 0.5);
    assert.ok(seen > hair && seen < hair + 8, `${seen} against ${hair}`);
  }
});

test("the resting sway never takes the picture past the window's edge", () => {
  const Y = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0);
  for (const [unit, r, height] of [[1.26, 98, 793], [1.26, 130, 793], [1.26, 205, 793], [0.72, 98, 420]]) {
    const edge = height / 2, focal = 1.9 * height, rest = bandTop(edge - EDGE * unit, r, unit, focal);
    let top = -Infinity;
    for (let t = 0; t < HOLD + 6; t += 0.05) {
      const p = haloPose({ kind: "hold", t, still: false }, t);
      // The coin stands 7 out from the band, up to 60 degrees round it.
      for (let turn = -1; turn <= 1; turn += 0.1) {
        const seen = new THREE.Vector3(0, 22, r + 7).applyAxisAngle(Y, turn + p.spin).applyAxisAngle(X, p.tilt).multiplyScalar(unit * p.scale);
        top = Math.max(top, ((seen.y + rest) * focal) / (focal - seen.z));
      }
    }
    assert.ok(top < edge - 3, `${r}: ${top} against ${edge}`);
  }
});

test("the picture moves down only as far as the band needs, and never past her chin", () => {
  const unit = 1.26, r = 98, focal = 1600, height = 793, limit = height / 2 - 2;
  for (const y of [100, 250, 330]) assert.ok(Math.abs(bandTop(limitFor(y, r, unit, focal), r, unit, focal) - y) < 1e-6);
  const fits = bandTop(limit, r, unit, focal);
  assert.equal(makeRoom(fits - 1, limit, r, unit, focal, height, { y: 180, hh: 90 }), 0);
  const moved = makeRoom(fits + 40, limit, r, unit, focal, height, { y: 180, hh: 90 });
  assert.ok(Math.abs(bandTop(limit + moved, r, unit, focal) - (fits + 40)) < 1e-6);
  assert.ok(makeRoom(fits + 900, limit, r, unit, focal, height, { y: 180, hh: 90 }) < height / 4);
  // Her chin is already at the bottom of the window.
  assert.equal(makeRoom(fits + 40, limit, r, unit, focal, height, { y: 0, hh: height / 2 }), 0);
});
