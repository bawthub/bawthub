import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * TASK-2168: one tab component. Every ARIA tab list is `ViewTabs`, so tabs
 * share one look, size and keyboard model. A segmented input is a radio group
 * (`SegmentedControl`); a navigation row uses links with `aria-current`.
 */
const SRC = fileURLToPath(new URL("../..", import.meta.url));
const ALLOWED = new Set(["lib/ui/ViewTabs.tsx"]);
const TABLIST = /role\s*[:=]\s*\{?\s*["'`]tablist["'`]/;
const TAB = /role\s*[:=]\s*\{?\s*["'`]tab["'`]/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path);
    if (!/\.(tsx?|jsx?)$/.test(entry.name) || /\.(test|spec|browser)\.[jt]sx?$/.test(entry.name)) return [];
    return [path];
  });
}

test("TASK-2168 tab lists and tabs are rendered only by ViewTabs", () => {
  const offenders = sourceFiles(SRC)
    .map((path) => relative(SRC, path).split("\\").join("/"))
    .filter((file) => !ALLOWED.has(file))
    .filter((file) => {
      const text = readFileSync(join(SRC, file), "utf8");
      return TABLIST.test(text) || TAB.test(text);
    });
  assert.deepEqual(offenders, [], `Use ViewTabs (views) or SegmentedControl (inputs) instead of a hand-written tab list:\n${offenders.join("\n")}`);
});

test("TASK-2168 the tab rule matches the forms it is meant to catch", () => {
  for (const sample of ['role="tablist"', "role='tab'", 'role={"tablist"}', 'role: "tab"']) {
    assert.ok(TABLIST.test(sample) || TAB.test(sample), sample);
  }
  assert.ok(!TAB.test('role="tabpanel"'));
});
