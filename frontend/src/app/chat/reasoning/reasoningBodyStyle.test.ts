import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { REASONING_BODY_BASE_CLASS } from "./reasoningBodyStyle";

const css = readFileSync(new URL("../../globals.css", import.meta.url), "utf8");

test("reasoning keeps rich markdown but has no inset dark cards", () => {
  assert.match(REASONING_BODY_BASE_CLASS, /\bmarkdown-body chat-markdown reasoning-markdown\b/);
  const transparentRule = css.match(/((?:\.reasoning-markdown[^{}]+,?\s*)+)\{\s*background: transparent;\s*\}/)?.[1] ?? "";
  for (const item of ["md-ul", "md-ol", "md-blockquote", "md-inline-code", "md-pre", "md-table-wrap", "md-th", "md-table tr:hover .md-td"]) {
    assert.ok(transparentRule.includes(`.reasoning-markdown .${item}`), `${item} must blend with the reasoning surface`);
  }
  // Ordinary messages still get the normal code treatment.
  assert.match(css, /\.md-pre\s*\{\s*background: rgba\(0, 0, 0, 0\.55\)/);
});

test("the live reasoning window does not darken its fill on hover or focus", () => {
  const hoverRule = css.match(/\.floating-glass-surface\.floating-reasoning-window:hover,\s*\.floating-glass-surface\.floating-reasoning-window:focus-within\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.ok(hoverRule);
  assert.doesNotMatch(hoverRule, /background\s*:/);
  const floatingWindow = readFileSync(new URL("../FloatingReasoningWindow.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(floatingWindow, /group-(?:hover|focus-within)\/reasoning:bg-/);
});
