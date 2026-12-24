import assert from "node:assert/strict";
import test from "node:test";
import {
  heldToolCardOpen as held, isLongDraft, resolveToolCardExpansion as resolve,
  syncToolCardDensity as sync, toolCardOwnsRow as ownsRowFor, type ToolCardExpansionState,
} from "./toolCardExpansion";
import type { ToolCardDensity } from "./toolCardDensity";

for (const density of ["minimal", "preview", "expanded"] as const) {
  test(`${density}: open A, open B, close A leaves B open`, () => {
    let a: ToolCardExpansionState = { density, override: null };
    let b: ToolCardExpansionState = { density, override: null };
    const untouchedB = resolve(b, false);
    a = { ...a, override: true };
    assert.deepEqual(resolve(a, false), { expanded: true, hideBody: false });
    assert.deepEqual(resolve(b, false), untouchedB);
    b = { ...b, override: true };
    assert.equal(resolve(a, false).expanded, true);
    assert.equal(resolve(b, false).expanded, true);
    a = { ...a, override: false };
    assert.deepEqual(resolve(a, false), { expanded: false, hideBody: true });
    assert.deepEqual(resolve(b, false), { expanded: true, hideBody: false });
  });
}

test("bulk densities distinguish compact, preview and full", () => {
  for (const [density, expanded, hideBody] of [
    ["minimal", false, true], ["preview", false, false], ["expanded", true, false],
  ] as const) {
    assert.deepEqual(resolve({ density, override: null }, true), { expanded, hideBody });
  }
});

test("stream renders preserve overrides; a new card follows density", () => {
  const a: ToolCardExpansionState = { density: "minimal", override: true };
  assert.equal(sync(a, "minimal"), a);
  assert.equal(resolve(sync(a, "minimal"), false).expanded, true);
  assert.equal(resolve({ density: "minimal", override: null }, false).hideBody, true);
});

test("changing density resets overrides even when returning to an earlier density", () => {
  let state: ToolCardExpansionState = { density: "minimal", override: true };
  for (const density of ["preview", "expanded", "minimal", null] satisfies (ToolCardDensity | null)[]) {
    state = sync(state, density);
    assert.deepEqual(state, { density, override: null });
  }
});

test("Full is a default, not a lock preventing manual collapse", () => {
  assert.deepEqual(resolve({ density: "expanded", override: false }, true), { expanded: false, hideBody: true });
});

test("approval/question visibility wins over all density and local choices", () => {
  for (const density of ["minimal", "preview", "expanded", null] as const) {
    assert.deepEqual(resolve({ density, override: false }, false, true), { expanded: true, hideBody: false });
  }
});

test("agent containers expose children by default but can be manually collapsed", () => {
  for (const density of ["minimal", "preview", "expanded"] as const) {
    assert.equal(resolve({ density, override: null }, false, false, true).expanded, true);
    assert.deepEqual(resolve({ density, override: false }, false, false, true), { expanded: false, hideBody: true });
  }
});

test("Min temporarily previews pending tools without changing stored density", () => {
  const state: ToolCardExpansionState = { density: "minimal", override: null };
  assert.deepEqual(resolve(state, false, false, false, true), { expanded: false, hideBody: false });
  assert.deepEqual(resolve(state, false, false, false, false), { expanded: false, hideBody: true });
  assert.deepEqual(state, { density: "minimal", override: null });
});

test("pending preview preserves explicit open/close choices through completion", () => {
  for (const override of [true, false]) {
    const state: ToolCardExpansionState = { density: "minimal", override };
    for (const pending of [true, false, true]) {
      assert.deepEqual(resolve(state, false, false, false, pending), { expanded: override, hideBody: !override });
    }
  }
});

test("running Med stays in its preview clamp and keeps that level on completion", () => {
  const state: ToolCardExpansionState = { density: "preview", override: null };
  assert.deepEqual(resolve(state, false, false, false, false, true), { expanded: false, hideBody: false });
  assert.deepEqual(resolve(state, false, false, false, true, true), { expanded: false, hideBody: false });
  assert.deepEqual(resolve(state, false, false, false, false, false), { expanded: false, hideBody: false });
  assert.deepEqual(state, { density: "preview", override: null });
});

test("running Med respects manual open and collapse through completion", () => {
  for (const override of [true, false]) {
    const state: ToolCardExpansionState = { density: "preview", override };
    for (const pending of [true, false, true]) {
      assert.deepEqual(resolve(state, false, false, false, false, pending), { expanded: override, hideBody: !override });
    }
  }
});

test("no density promotes a running card to Full; approvals/containers stay fully open", () => {
  for (const density of ["preview", "expanded", null] as const) {
    const state = { density, override: null };
    assert.deepEqual(resolve(state, false, false, false, false, true), resolve(state, false));
  }
  const state: ToolCardExpansionState = { density: "minimal", override: null };
  assert.deepEqual(resolve(state, false, true, false, true, true), { expanded: true, hideBody: false });
  assert.deepEqual(resolve(state, false, false, true, true, true), { expanded: true, hideBody: false });
});

test("without density a card follows its default until manually overridden", () => {
  assert.equal(resolve({ density: null, override: null }, true).expanded, true);
  assert.equal(resolve({ density: null, override: null }, false).hideBody, true);
  assert.equal(resolve({ density: null, override: true }, false).expanded, true);
});

test("failed Min tool opens its preview, even if it failed before previewing", () => {
  // previewReady=false: a fast failure that never reached the delayed preview.
  const min: ToolCardExpansionState = { density: "minimal", override: null };
  assert.deepEqual(resolve(min, false, false, false, false, false, true), { expanded: false, hideBody: false });
  assert.deepEqual(resolve(min, false, false, false, false, false, false), { expanded: false, hideBody: true });
});

test("failed Med tool opens fully; success returns to preview", () => {
  const med: ToolCardExpansionState = { density: "preview", override: null };
  assert.deepEqual(resolve(med, false, false, false, false, false, true), { expanded: true, hideBody: false });
  assert.deepEqual(resolve(med, false, false, false, false, false, false), { expanded: false, hideBody: false });
});

test("a failure expands even when the card defaults closed without a density", () => {
  assert.deepEqual(resolve({ density: null, override: null }, false, false, false, false, false, true), { expanded: true, hideBody: false });
});

test("manual choices beat a failure; running calls are not held", () => {
  const med: ToolCardExpansionState = { density: "preview", override: null };
  assert.deepEqual(resolve({ ...med, override: false }, false, false, false, false, false, true), { expanded: false, hideBody: true });
  assert.equal(held({ ...med, override: false }, false, true), null);
  assert.equal(held(med, true, true), null);
  assert.equal(held(sync(med, "minimal"), false, true), "preview");
});

// TASK-1465: a two-column group gives a row to every card that shows more than
// the group's density, by one rule: a failed card isn't a special case.
const ownsRow = (state: ToolCardExpansionState, opts: { pending?: boolean; failed?: boolean; previewReady?: boolean } = {}) =>
  ownsRowFor(state.density, resolve(state, false, false, false, opts.previewReady, opts.pending, opts.failed));

test("a failed Min card takes a row like a clicked one; quiet Min cards pair", () => {
  const min: ToolCardExpansionState = { density: "minimal", override: null };
  assert.equal(ownsRow(min, { failed: true }), true);
  assert.equal(ownsRow({ ...min, override: true }), true);
  assert.equal(ownsRow(min), false);
  assert.equal(ownsRow({ ...min, override: false }, { failed: true }), false);
  assert.equal(ownsRow(min, { pending: true, previewReady: true }), true);
});

test("Med previews pair while running too; failed or clicked cards take a row", () => {
  const med: ToolCardExpansionState = { density: "preview", override: null };
  assert.equal(ownsRow(med), false);
  assert.equal(ownsRow(med, { failed: true }), true);
  assert.equal(ownsRow(med, { pending: true }), false);
  assert.equal(ownsRow(med, { pending: true, previewReady: true }), false);
  assert.equal(ownsRow({ ...med, override: true }), true);
});

test("without a density only open cards take a row; Full gives every card one", () => {
  assert.equal(ownsRow({ density: null, override: null }), false);
  assert.equal(ownsRow({ density: null, override: null }, { failed: true }), true);
  assert.equal(ownsRow({ density: "expanded", override: null }), true);
  assert.equal(ownsRow({ density: "expanded", override: false }), false);
});

test("a long draft is over 6 lines or 400 characters across its arguments", () => {
  assert.equal(isLongDraft({ command: "git status" }), false);
  assert.equal(isLongDraft({ command: "a\nb\nc\nd\ne\nf" }), false);
  assert.equal(isLongDraft({ command: "a\nb\nc\nd\ne\nf\ng" }), true);
  assert.equal(isLongDraft({ command: "x".repeat(400) }), false);
  assert.equal(isLongDraft({ old_string: "x".repeat(200), new_string: "y".repeat(201) }), true);
  for (const none of [null, undefined, "x".repeat(900)]) assert.equal(isLongDraft(none), false);
});
