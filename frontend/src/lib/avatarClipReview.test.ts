import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyVote, applyVoteEdit, parseVote, type ClipVoteInput } from "./avatarClipReview";
import type { ClipTuning } from "./avatarClipTuning";

const base = { vetoedSlots: [] as never[], speed: 1 };

describe("applyVote", () => {
  it("leaves the clip alone on a thumbs up", () => {
    assert.deepEqual(applyVote(base, { verdict: "up", reasons: [], slot: "idle" }), base);
  });
  it("a down only flags the clip: it never turns it off", () => {
    assert.deepEqual(applyVote(base, { verdict: "down", reasons: ["too_much_movement"], slot: "idle" }), base);
  });
  it("steps the speed for too fast / too slow", () => {
    assert.deepEqual(applyVote(base, { verdict: "down", reasons: ["too_fast"], slot: "idle" }), { vetoedSlots: [], speed: 0.85 });
    assert.deepEqual(applyVote(base, { verdict: "down", reasons: ["too_slow"], slot: "talking" }), { vetoedSlots: [], speed: 1.15 });
  });
  it("clamps the speed", () => {
    assert.equal(applyVote({ vetoedSlots: [], speed: 0.42 }, { verdict: "down", reasons: ["too_fast"], slot: "idle" }).speed, 0.4);
  });
  it("only steps the speed when it comes with another reason", () => {
    assert.deepEqual(applyVote(base, { verdict: "down", reasons: ["too_fast", "looks_broken"], slot: "gesture" }), { vetoedSlots: [], speed: 0.85 });
  });
});

describe("parseVote", () => {
  const ok = { modelPath: "/models/A.vrm", clipId: "Idle_4", clipLabel: "Idle 4", slot: "idle", speed: 1, verdict: "up" };
  const vote = (v: unknown) => {
    const r = parseVote(v);
    assert.equal(typeof r, "object", String(r));
    return r as ClipVoteInput;
  };
  it("accepts an up vote", () => {
    const r = vote(ok);
    assert.equal(r.clipId, "Idle_4");
    assert.equal(r.verdict, "up");
    assert.deepEqual(r.reasons, []);
  });
  it("needs a reason or text on a down vote", () => {
    assert.equal(parseVote({ ...ok, verdict: "down" }), "a thumbs down needs a reason");
    assert.equal(vote({ ...ok, verdict: "down", note: "jerky" }).note, "jerky");
  });
  it("drops unknown reasons and rejects bad slots", () => {
    assert.deepEqual(vote({ ...ok, verdict: "down", reasons: ["too_fast", "nope"] }).reasons, ["too_fast"]);
    assert.equal(parseVote({ ...ok, slot: "dancing" }), "slot is invalid");
  });
  it("keeps a well-formed decision id and drops a bad one", () => {
    assert.equal(vote({ ...ok, decisionId: "m3k2-ab9" }).decisionId, "m3k2-ab9");
    assert.equal(vote({ ...ok, decisionId: "bad id!" }).decisionId, undefined);
  });
});

describe("TASK-3639 vote edits and screenshots", () => {
  const base: ClipTuning = { vetoedSlots: [], speed: 1 };
  it("a vote steps the speed at most once, however it is edited", () => {
    const first = applyVoteEdit(base, null, { verdict: "down", reasons: ["too_fast"], slot: "idle" });
    assert.deepEqual(first, { tuning: { vetoedSlots: [], speed: 0.85 }, speedStepped: true });
    // Removed (note only), then re-added: no second step.
    const noteOnly = applyVoteEdit(first.tuning, { speedStepped: true }, { verdict: "down", reasons: [], slot: "idle" });
    const readded = applyVoteEdit(noteOnly.tuning, { speedStepped: noteOnly.speedStepped }, { verdict: "down", reasons: ["too_fast"], slot: "idle" });
    assert.equal(readded.tuning.speed, 0.85);
    assert.equal(readded.speedStepped, true);
  });
  it("the first speed reason on an edited vote still corrects", () => {
    assert.equal(applyVoteEdit(base, { speedStepped: false }, { verdict: "down", reasons: ["too_slow"], slot: "idle" }).tuning.speed, 1.15);
    const up = applyVoteEdit(base, { speedStepped: false }, { verdict: "up", reasons: [], slot: "idle" });
    assert.deepEqual(up, { tuning: base, speedStepped: false });
  });
  it("an edit never turns the clip off", () => {
    assert.deepEqual(applyVoteEdit(base, { speedStepped: false }, { verdict: "down", reasons: ["looks_broken"], slot: "idle" }).tuning.vetoedSlots, []);
  });
  it("parseVote keeps a valid asset id and lets a screenshot stand in for a reason", () => {
    const v = parseVote({ modelPath: "m.vrm", clipId: "c", slot: "idle", verdict: "down", imageAssetId: "ma_0123456789AB" });
    assert.equal(typeof v === "string" ? v : v.imageAssetId, "ma_0123456789AB");
    assert.equal(parseVote({ modelPath: "m.vrm", clipId: "c", slot: "idle", verdict: "down", imageAssetId: "../etc" }), "a thumbs down needs a reason");
  });
});
