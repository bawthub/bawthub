import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import FullFileText from "./FullFileText";

test("read-only source is escaped, line-numbered and handles empty text", () => {
  const html = renderToStaticMarkup(<FullFileText text={'<script>alert("unsafe")</script>\nsecond\n'} path="test.txt" wrap />);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /File contents/);
  assert.match(html, />1<\/span>/);
  assert.match(html, />2<\/span>/);
  assert.match(renderToStaticMarkup(<FullFileText text="" path="empty" wrap />), /Empty file/);
});

test("large line counts require explicit progressive rendering", () => {
  const html = renderToStaticMarkup(<FullFileText text={Array.from({ length: 1200 }, (_, i) => `line-${i}`).join("\n")} path="file.txt" wrap />);
  assert.match(html, /Showing 1,000 of 1,200 lines/);
  assert.doesNotMatch(html, /line-1199/);
});
