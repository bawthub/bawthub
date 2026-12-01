import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { arrowExpansion, arrowRowKey, EXPANDED_TEXT_CLASS, isClamped, isSnippetTruncated, scopedKeys, withRow } from "./messageExpansion";

test("a snippet equal to the whole message is not truncated", () => {
  assert.equal(isSnippetTruncated("hello world", "hello world"), false);
});

test("whitespace-only differences are not truncation", () => {
  assert.equal(isSnippetTruncated("line one line two", "line one\n\n  line two\n"), false);
});

test("leading, trailing or both ellipses mark truncation", () => {
  const full = "a".repeat(100) + " needle " + "b".repeat(100);
  assert.equal(isSnippetTruncated("…" + full.slice(50, 190) + "…", full), true);
  assert.equal(isSnippetTruncated(full.slice(0, 140) + "…", full), true);
  assert.equal(isSnippetTruncated("…" + full.slice(-140), full), true);
});

test("a message that genuinely ends with an ellipsis is not mistaken for truncation", () => {
  assert.equal(isSnippetTruncated("well…", "well…"), false);
});

test("rows without full text never expand", () => {
  assert.equal(isSnippetTruncated("snippet", undefined), false);
  assert.equal(isSnippetTruncated("snippet", "   "), false);
});

test("clamp detection compares scroll and client height with rounding tolerance", () => {
  assert.equal(isClamped({ scrollHeight: 80, clientHeight: 60 }), true);
  assert.equal(isClamped({ scrollHeight: 60.5, clientHeight: 60 }), false);
  assert.equal(isClamped(null), false);
});

test("open rows only apply to the search request they were opened in", () => {
  const entry = { context: '["spotlight"]', keys: ["messages:abc"] };
  assert.deepEqual(scopedKeys(entry, '["spotlight"]'), ["messages:abc"]);
  // Same message id in the new query's results must not reopen without a fresh toggle.
  assert.deepEqual(scopedKeys(entry, '["spotlight help"]'), []);
  assert.deepEqual(scopedKeys(undefined, '["spotlight"]'), []);
});

test("opening another row keeps earlier rows open", () => {
  const one = withRow(undefined, "q", "a", true);
  const two = withRow(one, "q", "b", true);
  assert.deepEqual(two.keys, ["a", "b"]);
  assert.equal(withRow(two, "q", "a", true), two, "re-opening an open row is a no-op");
  assert.deepEqual(withRow(two, "q", "a", false).keys, ["b"], "Show less closes just that row");
});

test("opening a row under a new request starts from nothing", () => {
  const old = withRow(withRow(undefined, "q", "a", true), "q", "b", true);
  assert.deepEqual(withRow(old, "q2", "c", true), { context: "q2", keys: ["c"] });
});

test("→ expands and ← collapses only with the caret at the end of the query", () => {
  assert.equal(arrowExpansion("ArrowRight", true, false, true), true);
  assert.equal(arrowExpansion("ArrowLeft", true, true, true), false);
  assert.equal(arrowExpansion("ArrowRight", false, false, true), undefined, "mid-query → moves the caret");
  assert.equal(arrowExpansion("ArrowLeft", false, true, true), undefined, "mid-query ← moves the caret");
});

test("arrows leave the caret alone when there is nothing to change", () => {
  assert.equal(arrowExpansion("ArrowLeft", true, false, true), undefined, "← on a closed row is ordinary caret movement");
  assert.equal(arrowExpansion("ArrowRight", true, true, true), undefined, "already open");
  assert.equal(arrowExpansion("ArrowRight", true, false, false), undefined, "nothing hidden to show");
  assert.equal(arrowExpansion("ArrowDown", true, false, true), undefined);
});

test("→/← act on the focused result row, not the selection, when a row has focus", () => {
  assert.equal(arrowRowKey("messages:second", "messages:first"), "messages:second");
  assert.equal(arrowRowKey(undefined, "messages:first"), "messages:first", "query field falls back to the selection");
  assert.equal(arrowRowKey(undefined, undefined), undefined);
  const spotlight = readFileSync(new URL("./Spotlight.tsx", import.meta.url), "utf8");
  assert.match(spotlight, /arrowRowKey\(target\.dataset\.resultKey, selected\?\.key\)/);
  assert.doesNotMatch(spotlight, /expansion\.set\(selected\.key/);
});

test("rows never open on their own: no dwell timer or pointer triggers", () => {
  const hook = readFileSync(new URL("./useRowExpansion.ts", import.meta.url), "utf8");
  assert.doesNotMatch(hook, /setTimeout|onPointerMove|onPointerLeave|DWELL/);
  const results = readFileSync(new URL("./SearchResults.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(results, /onPointerMove|onPointerLeave/);
});

test("the expand toggle is visible on every pointer type, not touch only", () => {
  const results = readFileSync(new URL("./SearchResults.tsx", import.meta.url), "utf8");
  const toggle = results.match(/data-expand-toggle[\s\S]*?className="([^"]+)"/)?.[1];
  assert.ok(toggle, "toggle button found");
  assert.doesNotMatch(toggle, /(^|\s)hidden(\s|$)|pointer-coarse:flex/);
  assert.match(toggle, /(^|\s)flex(\s|$)/);
});

test("expanded text never contains overscroll, so wheel scrolling reaches the result list", () => {
  assert.doesNotMatch(EXPANDED_TEXT_CLASS, /overscroll-(contain|none)/);
  assert.match(EXPANDED_TEXT_CLASS, /max-h-\[50vh\]/);
});
