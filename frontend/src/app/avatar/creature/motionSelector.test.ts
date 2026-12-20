import assert from "node:assert/strict";
import { test } from "node:test";
import { MotionSelector, normalizeMovement, type Candidate } from "./motionSelector";
import { MixinPlayer, mixinCandidates } from "./mixins";
import type { MotionDecision } from "../../../lib/avatarClipTuning";

function idle(id: string, movement: number, features?: number[]): Candidate {
  return { id, label: id, kind: "pidle", region: "full", length: 8, slots: ["idle"], movement, ...(features ? { features: Float32Array.from(features) } : {}) };
}

/** A clock the test moves, and a seeded random. */
function rig(candidates: Candidate[], seed = 1) {
  let t = 1000;
  let s = seed;
  const decisions: MotionDecision[] = [];
  const selector = new MotionSelector({
    now: () => t,
    random: () => ((s = (s * 16807) % 2147483647) / 2147483647),
    onDecision: (d) => decisions.push(d),
  });
  selector.register(candidates);
  return { selector, decisions, advance: (dt: number) => { t += dt; } };
}

test("standing still, calm clips win and busy ones play slower", () => {
  const { selector, advance } = rig([idle("calm", 0.2, [0, 0]), idle("busy", 0.9, [5, 5])]);
  const counts = { calm: 0, busy: 0 };
  for (let i = 0; i < 200; i++) {
    const c = selector.choose({ slot: "idle" }).candidate!;
    counts[c.id as "calm" | "busy"]++;
    advance(600); // far apart, so repetition doesn't decide it
  }
  assert.ok(counts.calm > counts.busy * 3, JSON.stringify(counts));
  assert.equal(selector.speedFor(selector.candidate("calm")!, "idle"), 1);
  assert.ok(selector.speedFor(selector.candidate("busy")!, "idle") < 0.9);
  // Talking doesn't slow it.
  assert.equal(selector.speedFor({ ...selector.candidate("busy")!, slots: ["talking"] }, "talking"), 1);
});

test("a look-alike of what just played counts as a repeat, not only the same clip", () => {
  // a and a2 look alike; b is different and a little busier.
  const { selector, advance } = rig([idle("a", 0.3, [0, 0, 0]), idle("a2", 0.3, [0.05, 0, 0]), idle("b", 0.45, [3, 3, 3]), idle("c", 0.45, [-3, 3, -3])]);
  const now = 1000;
  assert.ok(selector.similarity(selector.candidate("a")!, selector.candidate("a2")!) > 0.9);
  assert.ok(selector.similarity(selector.candidate("a")!, selector.candidate("b")!) < 0.1);
  selector.forced("a", "idle", "test");
  const fresh = selector.score(selector.candidate("b")!, { slot: "idle" }, now)!.score;
  const twin = selector.score(selector.candidate("a2")!, { slot: "idle" }, now)!.score;
  assert.ok(twin < fresh, `twin ${twin} vs fresh ${fresh}`);
  // The penalty fades with time.
  advance(600);
  const later = selector.score(selector.candidate("a2")!, { slot: "idle" })!.score;
  assert.ok(later > fresh);
});

test("vetoes drop a clip from that slot only; speed comes from its tuning", () => {
  const both: Candidate = { ...idle("x", 0.5), slots: ["idle", "talking"] };
  const { selector } = rig([both, idle("y", 0.5)]);
  selector.setTuning("x", { vetoedSlots: ["idle"], speed: 0.7 });
  for (let i = 0; i < 20; i++) assert.equal(selector.choose({ slot: "idle" }).candidate!.id, "y");
  const talk = selector.choose({ slot: "talking" }, ["x"]);
  assert.equal(talk.candidate!.id, "x");
  assert.equal(talk.speed, 0.7);
});

test("gestures need a reason; the classifier raises the matching one without overriding the cue", () => {
  const g = (id: string, tags: string[]): Candidate => ({ id, label: id, kind: "gesture", region: "upper", length: 3, slots: ["gesture"], movement: 0.5, tags });
  const { selector, decisions, advance } = rig([g("Shrug", ["question"]), g("Nod", ["agree"]), g("Wave", ["wave"])]);
  assert.equal(selector.choose({ slot: "gesture" }).candidate, null);
  const counts: Record<string, number> = {};
  for (let i = 0; i < 100; i++) {
    const id = selector.choose({ slot: "gesture", cue: "question", classifier: "agree" }).candidate!.id;
    counts[id] = (counts[id] ?? 0) + 1;
    advance(600);
  }
  assert.ok(!counts.Wave);
  assert.ok(counts.Shrug > counts.Nod, JSON.stringify(counts));
  const last = decisions.at(-1)!;
  assert.equal(last.slot, "gesture");
  assert.deepEqual(last.signals, { cue: "question", classifier: "agree" });
  assert.ok(last.top.length >= 2 && last.top[0].score >= last.top[1].score);
  assert.match(last.why, /cue/);
});

test("energetic clips wait for a loud voice", () => {
  const talk = (id: string, tags?: string[]): Candidate => ({ id, label: id, kind: "base", region: "full", length: 4, slots: ["talking"], movement: 0.6, tags });
  const { selector, advance } = rig([talk("Chat"), talk("Passionate", ["energetic"])]);
  const pick = (energy: number) => {
    let n = 0;
    for (let i = 0; i < 100; i++) {
      if (selector.choose({ slot: "talking", energy }).candidate!.id === "Passionate") n++;
      advance(600);
    }
    return n;
  };
  assert.ok(pick(0) < 10);
  assert.ok(pick(1) > 30);
});

test("history survives a new selector and old entries are forgotten", () => {
  const { selector } = rig([idle("a", 0.3)]);
  selector.forced("a", "idle", "test");
  const next = new MotionSelector({ history: [...selector.recent], now: () => 1000 });
  next.register([idle("a", 0.3)]);
  assert.ok(next.repeatPenalty(next.candidate("a")!) > 0.9);
  assert.equal(new MotionSelector({ history: [{ id: "a", at: 1 }], now: () => 1000 }).recent.length, 1);
  const old = new MotionSelector({ history: [{ id: "a", at: 1 }], now: () => 5000 });
  old.forced("a", "idle", "test");
  assert.equal(old.recent.length, 1);
});

test("movement is relative to the library's median", () => {
  const m = normalizeMovement([0.02, 0.04, 0.08, 0]);
  assert.equal(m[1], 0.5);
  assert.ok(m[0] < 0.5 && m[2] > 0.5);
  assert.equal(m[3], 0);
});

test("mix-ins are chosen per slot, ease in and out, then wait a gap", () => {
  const { selector } = rig(mixinCandidates());
  const ids = mixinCandidates().map((m) => m.id);
  const chosen: string[] = [];
  const player = new MixinPlayer((slot) => {
    const c = selector.choose({ slot }, ids, "mixin");
    if (c.candidate) chosen.push(c.candidate.id);
    return c.candidate ? { id: c.candidate.id, speed: c.speed } : null;
  }, () => 0.5, 0);
  player.setSlot("thinking", 0);
  let peak = 0;
  let t = 0;
  for (; t < 6; t += 1 / 30) {
    const o = player.update(t);
    peak = Math.max(peak, Math.abs(o.yaw) + Math.abs(o.pitch) + Math.abs(o.eyeYaw) + Math.abs(o.roll));
  }
  assert.ok(chosen.length >= 1);
  assert.ok(chosen.every((id) => mixinCandidates().find((m) => m.id === id)!.slots.includes("thinking")));
  assert.ok(peak > 0.05);
  // Listening never gets a thinking-only look.
  player.setSlot("listening", t);
  chosen.length = 0;
  for (let i = 0; i < 600; i++) player.update(t + i / 30);
  assert.ok(!chosen.includes("think-up") && !chosen.includes("glance-down"));
});

test("a body turn cues a look-away the same way round, once per gap", () => {
  const { selector, advance } = rig(mixinCandidates());
  const ids = mixinCandidates().map((m) => m.id);
  const chosen: string[] = [];
  const cues: (string | undefined)[] = [];
  const player = new MixinPlayer((slot, cue) => {
    cues.push(cue);
    const c = selector.choose({ slot, cue }, ids, "mixin");
    if (c.candidate) chosen.push(c.candidate.id);
    return c.candidate ? { id: c.candidate.id, speed: c.speed } : null;
  }, () => 0.9, 0);
  let yawSign = 0;
  for (let t = 0; t < 1; t += 1 / 30) {
    player.cueTurn(t, -1);
    const o = player.update(t);
    advance(1 / 30);
    if (o.yaw || o.eyeYaw) yawSign = Math.sign(o.yaw || o.eyeYaw);
  }
  assert.equal(cues.length, 1, "one cue starts one mix-in, not one per frame");
  assert.equal(cues[0], "turn");
  assert.ok(["look-away", "glance"].includes(chosen[0]), chosen[0]);
  assert.equal(yawSign, -1, "it looks the way the body turns");
});
