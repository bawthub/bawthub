import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * TASK-3692: a click on a task anywhere opens the shared task popup in place.
 * Link to a task with <TaskLink> (or AppLink, which intercepts task routes);
 * never hand-build a `/tasks/tasks/…` page link or router.push to one, which
 * navigates away to the tasks page first.
 */

const SRC = fileURLToPath(new URL("../..", import.meta.url));

/** A link or navigation whose target is the task page route. */
const ROUTE = /(href=|to=|push\(|navigate\(|replace\()\s*\{?\s*["'`]\/tasks\/tasks\//;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

test("no hand-built task page links outside TaskLink", () => {
  const hits = sources(SRC)
    .map((path) => relative(SRC, path))
    .filter((rel) => ROUTE.test(readFileSync(join(SRC, rel), "utf8")));
  assert.deepEqual(hits, [], "use <TaskLink taskRef=…> so the task popup opens in place");
});
