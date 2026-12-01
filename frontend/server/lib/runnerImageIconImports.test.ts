// The production runner image copies src/lib and server (Dockerfile.vite),
// not src/app. The server dynamically imports @/lib/iconFetcher, so its whole
// local import graph must stay inside those directories or the import fails in prod
// and container icons silently never localize.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "../..");

function resolveLocal(spec: string, fromFile: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(root, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else return null;
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (existsSync(cand) && !cand.endsWith(path.sep)) {
      try {
        readFileSync(cand);
        return cand;
      } catch {
        /* directory */
      }
    }
  }
  return base;
}

test("iconFetcher's local import graph stays inside what the runner copies", () => {
  // Directories Dockerfile.vite copies into the runner image.
  const copied = [path.join(root, "src", "lib") + path.sep, path.join(root, "server") + path.sep];
  const start = path.join(root, "src", "lib", "iconFetcher.ts");
  const seen = new Set<string>();
  const queue = [start];
  const outside: string[] = [];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const src = readFileSync(file, "utf8");
    const specs = [...src.matchAll(/(?:^|\n)\s*(?:import|export)[^"']*?from\s*["']([^"']+)["']/g)].map(
      (m) => m[1],
    );
    for (const spec of specs) {
      const resolved = resolveLocal(spec, file);
      if (!resolved) continue;
      if (!copied.some((dir) => resolved.startsWith(dir))) {
        outside.push(`${path.relative(root, file)} -> ${spec}`);
        continue;
      }
      if (existsSync(resolved)) queue.push(resolved);
    }
  }
  assert.deepEqual(outside, []);
  assert.ok(seen.size > 1, "walker should follow at least one local import");
});
