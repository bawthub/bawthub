import assert from "node:assert/strict";
import test from "node:test";

import { applyEdits, pendingDelta, settleEdits } from "./settingsEdits";

type S = { temp: number; cfg_coef: number; voice: string };
const saved: S = { temp: 0.6, cfg_coef: 2, voice: "mira" };

test("draft is baseline plus touched keys only", () => {
  assert.deepEqual(applyEdits(saved, { temp: 0.8 }), { temp: 0.8, cfg_coef: 2, voice: "mira" });
});

test("refresh moves untouched fields; delta never reverts another tab's change", () => {
  const edits = { temp: 0.8 };
  // Another tab saved cfg_coef=3; this tab refreshes while its temp edit is pending.
  const refreshed: S = { ...saved, cfg_coef: 3 };
  assert.equal(applyEdits(refreshed, edits).cfg_coef, 3);
  assert.deepEqual(pendingDelta(refreshed, edits), { temp: 0.8 });
});

test("an edit that now matches the refreshed baseline is no longer dirty", () => {
  assert.deepEqual(pendingDelta({ ...saved, temp: 0.8 }, { temp: 0.8 }), {});
});

test("a completed save settles sent edits but keeps edits made mid-save", () => {
  const sent = { temp: 0.8, voice: "nova" };
  const edits = { temp: 0.9, voice: "nova" }; // temp moved again while saving
  assert.deepEqual(settleEdits(edits, sent), { temp: 0.9 });
  assert.deepEqual(settleEdits(sent, sent), {});
});

test("null values are real edits (reset-to-env-default)", () => {
  const base = { latency_mode: 1 as number | null };
  assert.deepEqual(pendingDelta(base, { latency_mode: null }), { latency_mode: null });
  assert.deepEqual(settleEdits({ latency_mode: null }, { latency_mode: null }), {});
});
