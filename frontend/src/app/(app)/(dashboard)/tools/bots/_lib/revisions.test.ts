import { strict as assert } from "node:assert";
import { test } from "node:test";
import { persistRevisions } from "./revisions";
import { isSelectionCurrent } from "./selectionGuard";
import type { PromptRevision } from "./types";

const rev = (prompt: string): PromptRevision => ({ id: prompt, timestamp: 1, prompt, label: "x" });

test("TASK-2227: revisions are not written under a slug they were not loaded for", () => {
  const rows = new Map<string, PromptRevision[]>();
  const write = (slug: string, list: PromptRevision[]) => { rows.set(slug, list); };
  // First load: selection set, revisions still the initial [] (owner "").
  assert.equal(persistRevisions("a", "", [], write), false);
  // Switch A -> B before B's list loads: A's list must not land in B's key.
  assert.equal(persistRevisions("b", "a", [rev("a1")], write), false);
  assert.equal(rows.size, 0);
  // Once B's list is loaded it persists normally.
  assert.equal(persistRevisions("b", "b", [rev("b1")], write), true);
  assert.deepEqual(rows.get("b"), [rev("b1")]);
});

test("TASK-2227: save/reactivate responses only apply to the bot they started on", () => {
  assert.equal(isSelectionCurrent("a", "a"), true);
  assert.equal(isSelectionCurrent("a", "b"), false);
  assert.equal(isSelectionCurrent("", ""), false);
});
