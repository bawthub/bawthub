import { strict as assert } from "node:assert";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

/**
 * TASK-1407 guard: a `fixed inset-0` overlay under src/app/(app) renders inside
 * `.workspace-route-pane`, whose container query traps position:fixed, unless
 * it is portaled to document.body. Each such line must sit just inside a
 * `<ViewportOverlay` (preferred: it also owns Escape, backdrop click and focus
 * return) or a legacy `createPortal(` within the lines above.
 * Heuristic by design: it catches the common "return (<div fixed inset-0" shape.
 */
const ROOT = join(import.meta.dirname, "../../app/(app)");
const PORTAL = /<ViewportOverlay\b|createPortal\(/;
const LOOKBACK = 6;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

test("full-screen overlays under (app) are portaled out of the route pane", () => {
  const offenders: string[] = [];
  for (const file of sources(ROOT)) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (!/\bfixed inset-0\b/.test(line)) return;
      const above = lines.slice(Math.max(0, i - LOOKBACK), i + 1).join("\n");
      if (!PORTAL.test(above)) offenders.push(`${relative(ROOT, file)}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], `Wrap these overlays in <ViewportOverlay> from @/lib/ui:\n${offenders.join("\n")}`);
});
