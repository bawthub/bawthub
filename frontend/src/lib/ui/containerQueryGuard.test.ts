import { strict as assert } from "node:assert";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

/**
 * TASK-1335 guard: globals.css (TASK-543) collapses grids inside
 * `.workspace-route-pane` by class SUBSTRING, e.g. `[class*="xl:grid-cols-"]`.
 * A named container variant such as `@4xl:grid-cols-…` or `@lg:col-span-…`
 * contains that substring, so a pinned chat forces it to one column while the
 * container query still lays out the children for the wide grid. Container
 * grids must use an arbitrary size instead: `@[48rem]:grid-cols-…`.
 */
const ROOT = join(import.meta.dirname, "../..");
// Includes @max-*/@min-* named forms: `@max-3xl:grid-cols-` contains `xl:grid-cols-` too.
const CLASH = /@(?:(?:max|min)-)?(?:[2-7]?xl|lg|md):(?:grid-cols|col-span)-/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

test("container-query grid classes never match the route-pane collapse selectors", () => {
  const offenders: string[] = [];
  for (const file of sources(ROOT)) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      for (const match of line.matchAll(CLASH)) offenders.push(`${relative(ROOT, file)}:${i + 1} ${match[0]}`);
    });
  }
  assert.deepEqual(offenders, [], `Use an arbitrary container size (e.g. @[48rem]:grid-cols-…):\n${offenders.join("\n")}`);
});
