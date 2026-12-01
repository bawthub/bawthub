import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/** Authored CSS only (not generated Tailwind/vendor code). Strip comments
 * first, so disabled diagnostic loops cannot create either hits or exemptions. */
function violations(css: string): string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const frames = new Map<string, string[]>();
  for (const match of source.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{/g)) {
    let depth = 1, end = match.index! + match[0].length;
    const start = end;
    while (depth && end < source.length) {
      if (source[end] === "{") depth++;
      if (source[end] === "}") depth--;
      end++;
    }
    const props = [...source.slice(start, end - 1).matchAll(/(?:^|[;{])\s*([\w-]+)\s*:/g)].map(x => x[1]);
    frames.set(match[1], props.filter(p => p !== "opacity" && p !== "transform"
      && p !== "animation-timing-function"));
  }
  const failures: string[] = [];
  for (const rule of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = [...rule[2].matchAll(/(?:^|;)\s*animation(?:-[\w-]+)?\s*:\s*([^;]+)/g)]
      .map(x => x[1]).join(" ");
    if (!/\binfinite\b/.test(declarations)) continue;
    const selector = rule[1].trim();
    if (/\b(?:attention|unread|error|offline|failed|cancelled|stopped|connected)\b/.test(selector)) {
      failures.push(`${selector}: persistent state loops`);
    }
    for (const name of declarations.match(/[\w-]+/g) ?? []) {
      const paint = frames.get(name);
      if (paint?.length) failures.push(`${selector}: ${name} animates ${paint.join(", ")}`);
    }
  }
  return failures;
}

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? cssFiles(path) : path.endsWith(".css") ? [path] : [];
  });
}

test("all authored looping keyframes are compositor-only; persistent states never loop", () => {
  const root = new URL("..", import.meta.url);
  const css = cssFiles(root.pathname).map(path => readFileSync(path, "utf8")).join("\n");
  assert.deepEqual(violations(css), []);
});

test("guard catches paint, animated custom properties, persistent states and split declarations", () => {
  for (const property of ["box-shadow", "filter", "backdrop-filter", "background", "background-position", "border-radius", "--sweep"]) {
    const css = `@keyframes bad {from {${property}: 0;} to {${property}: 1;}}
      .busy {animation: bad 2s ease infinite;}`;
    assert.equal(violations(css).length, 1, property);
  }
  assert.equal(violations("@keyframes a {to {opacity: 1;}} .unread {animation: a 1s infinite;}").length, 1);
  assert.equal(violations("@keyframes a {to {filter: blur(2px);}} .busy {animation-name: a; animation-iteration-count: infinite;}").length, 1);
  assert.deepEqual(violations("/* .idle {animation: bad 1s infinite;} */ @keyframes finite {to {box-shadow: none;}} .error {animation: finite 240ms 1;}"), []);
});
