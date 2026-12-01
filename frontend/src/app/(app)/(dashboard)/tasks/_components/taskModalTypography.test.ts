import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./TaskDetailView.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("./taskModalTypography.css", import.meta.url), "utf8");

test("reading treatment is opt-in for modal details, not embedded task views", () => {
  assert.match(source, /variant === "modal" \? "task-detail-modal" : ""/);
  for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, "").split("}")) {
    if (rule.trim()) assert.ok(rule.trim().startsWith(".task-detail-modal"));
  }
  assert.doesNotMatch(css, /--(?:text-[\w-]+|minimum-text-size)\s*:/);
});

test("prose and metadata use existing roles without promoting monospace logs", () => {
  assert.match(css, /font-size: var\(--text-reading\)/);
  assert.match(css, /font-size: var\(--text-label\)/);
  assert.match(css, /font-size: var\(--text-subtitle\)/);
  assert.match(css, /:not\(:where\(pre, pre \*, code, code \*, \.font-mono, \.font-mono \*\)\)/);
  assert.match(css, /\.md-pre[\s\S]*?calc\(var\(--text-label\) \* 0\.78\)/);
  assert.match(css, /\.md-inline-code[\s\S]*?calc\(var\(--text-label\) \* 0\.85\)/);
});
