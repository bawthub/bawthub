/**
 * The production image (Dockerfile.vite runner stage) copies only server/ and
 * src/lib/ from the source tree. A runtime import of anything else under src/
 * builds fine and works under dev HMR, then crash-loops the image (TASK-2198).
 * Type-only imports are erased and tests are not shipped, so both are allowed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SERVER = path.join(ROOT, "server");
const RUNTIME_SRC = path.join(ROOT, "src", "lib") + path.sep;
const SRC = path.join(ROOT, "src") + path.sep;

function serverFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : serverFiles(full);
    if (!/\.(ts|mts|js|mjs)$/.test(e.name) || /\.test\.[cm]?[jt]s$/.test(e.name)) return [];
    return [full];
  });
}

// Static `import ... from`, `export ... from`, bare `import "x"` and dynamic `import("x")`.
const SPEC = /(?:^|[\s;])(import|export)\s+(type\s+)?(?:[\s\S]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;

export function runtimeImportsOutsideCopySet(file: string, source: string): string[] {
  const bad: string[] = [];
  for (const m of source.matchAll(SPEC)) {
    if (m[2]) continue; // type-only
    const spec = m[3] ?? m[4];
    let target: string | null = null;
    if (spec.startsWith("@/")) target = path.join(ROOT, "src", spec.slice(2));
    else if (spec.startsWith(".")) target = path.resolve(path.dirname(file), spec);
    if (target && target.startsWith(SRC) && !target.startsWith(RUNTIME_SRC)) bad.push(spec);
  }
  return bad;
}

test("server runtime imports stay inside the image's copy set (server/, src/lib/)", () => {
  const offenders = serverFiles(SERVER).flatMap((f) =>
    runtimeImportsOutsideCopySet(f, readFileSync(f, "utf8")).map((s) => `${path.relative(ROOT, f)} -> ${s}`),
  );
  assert.deepEqual(offenders, []);
});

test("guard flags value imports outside src/lib and ignores type-only ones", () => {
  const f = path.join(SERVER, "lib", "x.ts");
  assert.deepEqual(runtimeImportsOutsideCopySet(f, 'import { A } from "@/app/a";'), ["@/app/a"]);
  assert.deepEqual(runtimeImportsOutsideCopySet(f, 'import "../../src/app/b";'), ["../../src/app/b"]);
  assert.deepEqual(runtimeImportsOutsideCopySet(f, 'export { C } from "@/app/c";'), ["@/app/c"]);
  assert.deepEqual(runtimeImportsOutsideCopySet(f, 'const d = await import("@/app/d");'), ["@/app/d"]);
  assert.deepEqual(runtimeImportsOutsideCopySet(f, 'import type { T } from "@/app/t";'), []);
  assert.deepEqual(runtimeImportsOutsideCopySet(f, 'import { L } from "@/lib/l";\nimport x from "hono";'), []);
});
