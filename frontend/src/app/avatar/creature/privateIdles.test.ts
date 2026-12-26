import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { decodeIdles, PrivateIdles, loadPrivateIdles } from "./privateIdles";
import { MotionSelector } from "./motionSelector";
import type { MotionDecision } from "../../../lib/avatarClipTuning";

/** Clip i holds the hips turned by its own angle and offset by (i + 1) * 200 units in x, so the offset names the clip. */
function fixture(n: number, names = false) {
  return { version: 1, bones: ["hips"], clips: Array.from({ length: n }, (_, i) => {
    const a = (i + 1) * 0.15;
    const frame = [Math.round(Math.sin(a / 2) * 32767), 0, 0, Math.round(Math.cos(a / 2) * 32767), (i + 1) * 200, 0, 0];
    return {
      ...(names ? { name: String(i + 1).padStart(2, "0") } : {}),
      duration: 4, group: i === n - 1 ? "expressive" : "quiet",
      samples: Buffer.from(new Int16Array(Array(3).fill(frame).flat()).buffer).toString("base64"),
    };
  }) };
}

function scene(n: number, selector: MotionSelector | (() => number) = () => 0) {
  const hips = new THREE.Object3D();
  const vrm = { meta: { metaVersion: "0" }, humanoid: { getNormalizedBoneNode: () => hips } } as unknown as VRM;
  const player = new PrivateIdles(vrm, decodeIdles(fixture(n, true))!, selector);
  const tick = (active = true, dt = 1 / 60) => {
    hips.position.set(0, 0, 0);
    player.update(dt, active);
    return -hips.position.x * 32767 / 200;
  };
  return { tick, player, vrm };
}

function seeded(seed = 7) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}

test("the selector picks every clip, never straight back to the one just played, with continuous fades", () => {
  let t = 1000;
  const decisions: MotionDecision[] = [];
  const selector = new MotionSelector({ random: seeded(), now: () => t, onDecision: d => decisions.push(d) });
  const { tick, player } = scene(6, selector);
  let last = 0;
  for (let i = 0; i < 60 * 90; i++) {
    t += 1 / 60;
    const x = tick();
    assert.ok(Math.abs(last - x) < 0.29, `jump at frame ${i}: ${last} -> ${x}`);
    last = x;
  }
  assert.equal(new Set(decisions.map(d => d.choice)).size, 6, decisions.map(d => d.choice).join(","));
  assert.ok(decisions.length >= 15);
  decisions.forEach((d, i) => i && assert.notEqual(d.choice, decisions[i - 1].choice));
  for (const d of decisions) {
    assert.equal(d.slot, "idle");
    assert.match(d.id, /^[\w-]+$/);
    assert.ok(d.p > 0 && d.p <= 1);
    assert.equal(d.top.length, 6);
  }
  const now = player.playing!;
  assert.match(now.id, /^pidle-0\d$/);
  assert.equal(now.label, `Idle ${now.id.slice(6)}`);
  assert.ok(decisions.some(d => d.id === now.decisionId));
});

test("a clip's stored speed sets how fast it plays", () => {
  const selector = new MotionSelector({ random: () => 0 });
  for (let i = 1; i <= 2; i++) selector.setTuning(`pidle-0${i}`, { vetoedSlots: [], speed: 2 });
  const { tick, player } = scene(2, selector);
  const first = Math.round(tick());
  assert.equal(player.playing, null); // not blended in yet
  for (let i = 0; i < 60; i++) tick();
  assert.equal(player.playing!.speed, 2);
  // A 4 s clip at double speed hands over within about 2 s of wall time.
  for (let i = 0; i < 150; i++) tick();
  assert.notEqual(Math.round(tick()), first);
});

test("vetoing every clip hands idle back to the ordinary controller until one is allowed again", () => {
  const selector = new MotionSelector({ random: () => 0 });
  selector.setTuning("pidle-01", { vetoedSlots: ["idle"], speed: 1 });
  const { tick, player } = scene(1, selector);
  for (let i = 0; i < 120; i++) assert.equal(Math.abs(tick()), 0);
  assert.equal(player.playing, null);
  selector.setTuning("pidle-01", { vetoedSlots: [], speed: 1 });
  for (let i = 0; i < 120; i++) tick();
  assert.equal(Math.round(tick()), 1);
  assert.equal(player.playing!.id, "pidle-01");
  // Vetoed while playing: it finishes the clip, then fades out instead of starting another.
  selector.setTuning("pidle-01", { vetoedSlots: ["idle"], speed: 1 });
  for (let i = 0; i < 60 * 6; i++) tick();
  assert.equal(player.playing, null);
  assert.equal(Math.abs(tick()), 0);
});

test("names give stable ids; a duplicate or bad name rejects the pack", () => {
  const named = decodeIdles(fixture(3, true))!;
  assert.deepEqual(named.clips.map(c => c.id), ["pidle-01", "pidle-02", "pidle-03"]);
  const unnamed = decodeIdles(fixture(2))!;
  assert.match(unnamed.clips[0].id, /^pidle-[0-9a-f]{8}$/);
  assert.equal(decodeIdles(fixture(2))!.clips[0].id, unnamed.clips[0].id);
  const dup = fixture(2, true); dup.clips[1].name = dup.clips[0].name;
  assert.equal(decodeIdles(dup), null);
  const bad = fixture(1, true); bad.clips[0].name = "../x y";
  assert.equal(decodeIdles(bad), null);
});

test("speech returns to the live pose; a single clip can loop and resume", () => {
  const { tick } = scene(1);
  for (let i = 0; i < 360; i++) tick();
  assert.equal(Math.round(tick()), 1);
  assert.ok(tick(false) > 0.9);
  for (let i = 0; i < 30; i++) tick(false);
  assert.equal(Math.abs(tick(false)), 0);
  for (let i = 0; i < 60; i++) tick();
  assert.equal(Math.round(tick()), 1);
});

test("broken data or absent owner access leaves the ordinary controller alone", async t => {
  const bad = fixture(1); bad.clips[0].samples = "AAAA";
  assert.equal(decodeIdles(bad), null);
  const fetcher = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  const signal = new AbortController().signal;
  const { vrm } = scene(1), at = new THREE.Vector3();
  assert.equal(await loadPrivateIdles("https://example.org/models/Rig.vrm", vrm, at, signal), null);
  assert.equal(fetcher.mock.callCount(), 0);
  assert.equal(await loadPrivateIdles("/models/Rig.vrm", vrm, at, signal), null);
  assert.equal(fetcher.mock.callCount(), 1);
});

test("a held clip fades in smoothly, replays past its end, and release hands back to the selector (TASK-3626)", () => {
  const selector = new MotionSelector({ random: seeded() });
  const { tick, player } = scene(6, selector);
  for (let i = 0; i < 120; i++) tick();
  const before = player.playing!.id;
  const target = before === "pidle-03" ? "pidle-04" : "pidle-03";
  assert.equal(player.hold("nope"), false);
  assert.equal(player.hold(target), true);
  assert.equal(player.heldId, target);
  // The label names the picked clip at once, so a thumb during the fade rates it.
  assert.equal(player.playing!.id, target);
  let last = tick();
  for (let i = 0; i < 60 * 20; i++) {
    const x = tick();
    assert.ok(Math.abs(last - x) < 0.29, `jump at frame ${i}: ${last} -> ${x}`);
    last = x;
    if (i > 60) assert.equal(player.playing!.id, target, `frame ${i}`); // 20 s = five passes of a 4 s clip
  }
  // A vetoed clip can still be held for review.
  selector.setTuning("pidle-05", { vetoedSlots: ["idle"], speed: 1 });
  player.hold("pidle-05");
  for (let i = 0; i < 60 * 6; i++) tick();
  assert.equal(player.playing!.id, "pidle-05");
  player.hold(null);
  assert.equal(player.heldId, null);
  for (let i = 0; i < 60 * 6; i++) tick();
  assert.notEqual(player.playing!.id, "pidle-05");
});

test("holding the clip already showing keeps its place instead of restarting it", () => {
  const { tick, player } = scene(3, seeded());
  for (let i = 0; i < 90; i++) tick();
  const id = player.playing!.id;
  const x = tick();
  player.hold(id);
  assert.ok(Math.abs(tick() - x) < 0.29);
  assert.equal(player.playing!.id, id);
});
