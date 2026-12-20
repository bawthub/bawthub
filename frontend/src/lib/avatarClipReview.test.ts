import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyVote, parseVote, type ClipVoteInput } from "./avatarClipReview";

const base = { vetoedSlots: [] as never[], speed: 1 };

describe("applyVote", () => {
  it("leaves the clip alone on a thumbs up", () => {
    assert.deepEqual(applyVote(base, { verdict: "up", reasons: [], slot: "idle" }), base);
  });
  it("vetoes only the slot it played in", () => {
    assert.deepEqual(applyVote(base, { verdict: "down", reasons: ["too_much_movement"], slot: "idle" }), { vetoedSlots: ["idle"], speed: 1 });
  });
  it("steps the speed instead of vetoing for too fast / too slow", () => {
    assert.deepEqual(applyVote(base, { verdict: "down", reasons: ["too_fast"], slot: "idle" }), { vetoedSlots: [], speed: 0.85 });
    assert.deepEqual(applyVote(base, { verdict: "down", reasons: ["too_slow"], slot: "talking" }), { vetoedSlots: [], speed: 1.15 });
  });
  it("clamps the speed", () => {
    assert.equal(applyVote({ vetoedSlots: [], speed: 0.42 }, { verdict: "down", reasons: ["too_fast"], slot: "idle" }).speed, 0.4);
  });
  it("vetoes as well when speed comes with another reason", () => {
    assert.deepEqual(applyVote(base, { verdict: "down", reasons: ["too_fast", "looks_broken"], slot: "gesture" }), { vetoedSlots: ["gesture"], speed: 0.85 });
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
