import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");

test("sidebar header follows the measured primary nav height without extra vertical padding", () => {
  const source = readFileSync(new URL("./AppMainNav.tsx", import.meta.url), "utf8");
  const header = source.match(/className="([^"]*app-top-nav-capsule-merge-down[^"]*)"/)?.[1] ?? "";
  assert.match(header, /h-\[var\(--app-top-bar-height,var\(--app-nav-height,46px\)\)\]/);
  assert.doesNotMatch(header, /\b(?:min-h-|py-|pt-|pb-)/);
});

test("shared nav height preserves fractional pixels for a continuous border at zoom", () => {
  const source = readFileSync(new URL("./AppMainNav.tsx", import.meta.url), "utf8");
  assert.match(source, /"--app-top-bar-height", `\$\{panel\.getBoundingClientRect\(\)\.height\}px`/);
  assert.doesNotMatch(source, /Math\.(?:round|ceil|floor)\(panel\.getBoundingClientRect\(\)\.height\)/);
  assert.match(source, /setProperty\("--app-nav-height", `\$\{bar\.getBoundingClientRect\(\)\.height\}px`\)/);
});

test("primary nav spans the remaining route pane without subtracting sidebar width", () => {
  const rules = [...css.matchAll(/\.app-primary-nav-dock\s*\{([^}]+)\}/g)];
  // No desktop breakpoint may reintroduce the shortened capsule.
  assert.equal(rules.length, 1);
  const declarations = rules[0][1];
  assert.match(declarations, /(?:^|;)\s*width:\s*calc\(100vw - var\(--workspace-route-pane-left, 0px\)\);/);
  assert.match(declarations, /max-width:\s*calc\(100vw - var\(--workspace-route-pane-left, 0px\)\);/);
  assert.doesNotMatch(declarations, /max-content|--app-right-panel-width/);
});

test("joined outline follows the real rail width and leaves existing glass surfaces intact", () => {
  const source = readFileSync(new URL("./AppMainNav.tsx", import.meta.url), "utf8");
  assert.match(source, /className="app-nav-joined-outline"/);
  assert.match(source, /app-top-nav-capsule-merge-down nav-fade-left/);
  assert.match(source, /app-top-nav-capsule-glass-airy app-top-nav-capsule-merge-up/);
  const rules = [...css.matchAll(/\.app-nav-joined-outline[^{}]*\{([^}]+)\}/g)];
  assert.equal(rules.length, 4);
  for (const [, declarations] of rules) {
    assert.doesNotMatch(declarations, /(?:background|backdrop-filter|box-shadow)\s*:/);
  }
  assert.match(rules[0][1], /grid-template-columns: minmax\(0, 1fr\) max-content/);
  assert.match(rules[1][1], /grid-area: 1 \/ 1 \/ 2 \/ 3/);
  assert.match(rules[2][1], /grid-area: 2 \/ 2/);
  const bridge = rules[3][1];
  assert.match(bridge, /grid-area: 2 \/ 1/);
  assert.match(bridge, /top: -1px/);
  assert.match(bridge, /margin-right: -1px/);
  assert.match(bridge, /border-top: 1px solid rgba\(125, 211, 252, 0\.18\)/);
  assert.match(bridge, /pointer-events: none/);
});

test("overlay clearance is scrollable at every width, not only on phones", () => {
  const rules = [...css.matchAll(/\.app-primary-nav-scroll-content::after\s*\{([^}]+)\}/g)];
  assert.equal(rules.length, 1);
  assert.match(rules[0][1], /flex:\s*0 0 var\(--app-right-panel-width, 0px\)/);
  // The clearance rule follows the dock directly at root, outside media blocks.
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(withoutComments, /\.app-primary-nav-dock\s*\{[^}]+\}\s*\.app-primary-nav-scroll-content::after\s*\{/);
});
