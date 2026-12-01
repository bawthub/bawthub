import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import DiffContentBody from "./DiffContentBody";

const base = { sideBySide: false, lineWrap: true, embedded: true } as const;
const text = (oldText: string, newText: string, extra = {}) => ({ oldText, newText, binary: false, truncated: false, ...extra });

test("binary, no-content, unchanged and error states explain themselves", () => {
  assert.match(renderToStaticMarkup(<DiffContentBody {...base} binaryHint />), /Binary file/);
  assert.match(renderToStaticMarkup(<DiffContentBody {...base} noContent />), /No content was captured/);
  assert.match(renderToStaticMarkup(<DiffContentBody {...base} diff={text("a", "a", { unchanged: true })} />), /No content changes/);
  const error = renderToStaticMarkup(<DiffContentBody {...base} error={new Error("snapshot gone")} onRetry={() => {}} />);
  assert.match(error, /snapshot gone/);
  assert.match(error, /Retry/);
  assert.match(error, /role="alert"/);
});

test("loading shows a skeleton; truncated content keeps its warning", () => {
  assert.match(renderToStaticMarkup(<DiffContentBody {...base} loading />), /aria-busy="true"/);
  const truncated = renderToStaticMarkup(<DiffContentBody {...base} diff={text("a\n", "b\n", { truncated: true })} />);
  assert.match(truncated, /truncated at 1 MB/);
  assert.match(truncated, /b/);
});

test("large diffs stay behind the explicit render safeguard", () => {
  const html = renderToStaticMarkup(<DiffContentBody {...base} diff={text("a\n", "b\n")} changedLinesHint={4001} />);
  assert.match(html, /Large diff \(4,001 changed lines\)/);
  const normal = renderToStaticMarkup(<DiffContentBody {...base} diff={text("a\n", "b\n")} changedLinesHint={2} />);
  assert.doesNotMatch(normal, /Large diff/);
});

test("embedded bodies never own a vertical scroll region", () => {
  const html = renderToStaticMarkup(<DiffContentBody {...base} diff={text("a\n", "b\n")} />);
  assert.doesNotMatch(html, /overflow-y-auto/);
  assert.doesNotMatch(html, /max-h-\[30vh\]/);
});
