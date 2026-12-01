import assert from "node:assert/strict";
import test from "node:test";
import {
  boardPrefsOf,
  boardPrefsToSave,
  hydrateBoardParams,
  readBoardPrefs,
  withBoardParams,
} from "./boardPrefs";

const url = (s: string) => new URLSearchParams(s);
const saved = { view: "status", updated: "30d", bot: "caid", priority: "HIGH" };

test("home lane links win over saved filters and lane changes are not saved", () => {
  const home = url("view=kanban&updated=all&lane=blocked");
  assert.equal(hydrateBoardParams(home, saved, null), null);
  assert.equal(boardPrefsToSave(home, { lane: "blocked" }), null);
  assert.deepEqual(readBoardPrefs({ lane: "doing", bot: "byte" }), { bot: "byte" });
  assert.equal(withBoardParams(home, { lane: "" }).get("lane"), null);
});

test("a bare board URL opens the saved board, keeping the search", () => {
  assert.equal(hydrateBoardParams(url(""), saved, null)?.toString(), "view=status&updated=30d&bot=caid&priority=HIGH");
  assert.equal(hydrateBoardParams(url("q=kanban"), saved, null)?.toString(), "q=kanban&view=status&updated=30d&bot=caid&priority=HIGH");
  // Before the server answers, this browser's copy opens it.
  assert.equal(hydrateBoardParams(url(""), undefined, { bot: "byte" })?.toString(), "bot=byte");
  // Nothing saved anywhere: the defaults.
  assert.equal(hydrateBoardParams(url(""), null, null), null);
  assert.equal(hydrateBoardParams(url(""), undefined, null), null);
});

test("a URL with board params wins: a shared link is not overwritten", () => {
  assert.equal(hydrateBoardParams(url("bot=byte"), saved, null), null);
  assert.equal(hydrateBoardParams(url("view=status&project=p9"), saved, { bot: "caid" }), null);
  // A link that spells out a default is still a link (Codex r1 should-fix).
  assert.equal(hydrateBoardParams(url("view=kanban"), saved, null), null);
  assert.equal(hydrateBoardParams(url("view=kanban"), undefined, { view: "status" }), null);
  assert.equal(hydrateBoardParams(url("bot=all&q=x"), saved, null), null);
  // Matching this browser's copy apart from the spelled default: still a link, not ours to move.
  assert.equal(hydrateBoardParams(url("view=kanban&bot=caid"), { bot: "byte" }, { bot: "caid" }), null);
  // Already showing the saved board: nothing to do.
  assert.equal(hydrateBoardParams(url("view=status&updated=30d&bot=caid&priority=HIGH"), saved, null), null);
});

test("the server's board replaces this browser's copy once it loads", () => {
  const local = { bot: "byte" };
  // The URL shows the local copy (hydrated before the server answered): move it to the server's.
  assert.equal(hydrateBoardParams(url("bot=byte"), { project: "p1" }, local)?.toString(), "project=p1");
  // Saved as the defaults (Clear filters): the URL drops the filters.
  assert.equal(hydrateBoardParams(url("bot=byte&q=x"), {}, local)?.toString(), "q=x");
});

test("a board change saves its view and filters, not the search", () => {
  const before = url("view=status&q=focus");
  const next = withBoardParams(before, { bot: "caid" });
  assert.equal(next.toString(), "view=status&q=focus&bot=caid");
  assert.deepEqual(boardPrefsToSave(next, { bot: "caid" }), { view: "status", bot: "caid" });
  assert.equal(boardPrefsToSave(withBoardParams(before, { q: "x" }), { q: "x" }), null);
  // Clear filters saves the cleared board, so the next visit opens it cleared.
  const cleared = withBoardParams(next, { project: "all", bot: "all", priority: "all" });
  assert.deepEqual(boardPrefsToSave(cleared, { project: "all", bot: "all", priority: "all" }), { view: "status" });
  // The saved board reopens a bare URL as it was left.
  assert.equal(hydrateBoardParams(url(""), boardPrefsToSave(next, { bot: "caid" }), null)?.toString(), "view=status&bot=caid");
});

test("an explicit seven-day filter is saved and Default clears it", () => {
  const explicit = withBoardParams(url("view=status"), { updated: "7d" });
  assert.deepEqual(boardPrefsOf(explicit), { view: "status", updated: "7d" });
  const reset = withBoardParams(explicit, { updated: "default" });
  assert.equal(reset.toString(), "view=status");
  assert.deepEqual(boardPrefsToSave(reset, { updated: "default" }), { view: "status" });
});

test("readBoardPrefs keeps only saved keys' non-default strings", () => {
  assert.equal(readBoardPrefs(null), null);
  assert.equal(readBoardPrefs(["view"]), null);
  assert.deepEqual(readBoardPrefs({ view: "kanban", bot: "caid", q: "x", priority: 3, project: "all", extra: "y" }), { bot: "caid" });
  assert.deepEqual(boardPrefsOf(url("q=x&updated=30d&project=all")), { updated: "30d" });
});
