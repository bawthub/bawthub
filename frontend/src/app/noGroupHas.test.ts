import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * TASK-3277: typing lagged because of one CSS shape. Tailwind compiles
 * `group-has-[X]/name:util` (and `peer-has-*`) to `.util:is(:where(.group):has(X) *)`.
 * Chrome can't scope that rule, so while any such rule exists in the app's CSS,
 * a keystroke in the composer marks every element on the page for a style recalc
 * (the whole document, about 2k elements in one pane and more in split view).
 * One rule is enough, even if no element on the page uses it.
 *
 * Put the state on the group element instead (`group-data-[…]/name:`), or use
 * a sibling selector (`[[data-x]+&]:`, `peer-*`). A `:has()` whose subject is
 * the styled element itself (`has-[…]:util`) is fine.
 */

const SRC = fileURLToPath(new URL("..", import.meta.url));

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (/\.(tsx?|css)$/.test(name) && !/\.(test|browser)\.tsx?$/.test(name)) yield path;
  }
}

// Tailwind variants that compile to `:has(…) *` or `:has(…) ~ *`, including an
// arbitrary variant with a descendant step such as `[html:has(X)_&]:util`
// (TASK-3290: that form restyled the whole avatar page per keystroke).
const TAILWIND = /\b(group|peer)-has-\[|\[[^\s"'`]*:has\([^\s"'`]*\)_[^\s"'`]*\]:/;
// Hand-written CSS: a `:has(…)` followed by a descendant or sibling combinator
// and another selector, e.g. `.a:has(.b) .c` or `.a:has(.b) ~ .c`.
const CSS = /:has\((?:[^()]|\([^()]*\))*\)\s*(?:[~+]\s*|\s)[.#[*a-zA-Z:]/;

test("no :has() group selectors that restyle the whole page per keystroke", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    text.split("\n").forEach((line, i) => {
      const css = file.endsWith(".css") && !line.trimStart().startsWith("/*") && !line.trimStart().startsWith("*");
      if (TAILWIND.test(line) || (css && CSS.test(line))) offenders.push(`${relative(SRC, file)}:${i + 1}: ${line.trim().slice(0, 140)}`);
    });
  }
  assert.deepEqual(offenders, [], "use group-data-[…] or a sibling selector instead (see this file's comment)");
});

test("the CSS pattern catches the descendant and sibling forms", () => {
  assert.ok(CSS.test(".a:has(.b) .c {"));
  assert.ok(CSS.test(".a:has(> [x]) ~ .c {"));
  assert.ok(CSS.test("html:has([data-nav]:hover) .x {"));
  assert.ok(!CSS.test(".chat-history-pane:has(> [data-stack] > :first-child) {"));
  assert.ok(!CSS.test(":where(:has(> .touch-hit)) {"));
  // Split so Tailwind's source scan (which reads test files too) doesn't
  // generate the very rule this file bans.
  assert.ok(TAILWIND.test("group" + "-has-[:focus-visible]/seek:opacity-100"));
  assert.ok(!TAILWIND.test('className="has-[[data-x]]:h-full"'));
  assert.ok(TAILWIND.test('className="[html:has(' + '[data-nav]:hover)_&]:top-4"'));
  assert.ok(!TAILWIND.test('className="[html[data-nav-hover]_&]:top-4"'));
});
