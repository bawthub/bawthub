/**
 * The production image (Dockerfile.vite runner stage) copies only server/ and
 * src/lib/ from the source tree. A runtime import of anything else under src/
 * builds fine and works under dev HMR, then crash-loops the image (TASK-2198).
 * Type-only imports are erased and tests are not shipped, so both are allowed.
 * A src/lib file counts once the server reaches it (TASK-3978); the rest of
 * src/lib is client code and may import anything.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

function runtimeImports(file: string, source: string): { spec: string; target: string }[] {
  return [...source.matchAll(SPEC)].flatMap((m) => {
    if (m[2]) return []; // type-only
    const spec = m[3] ?? m[4];
    if (spec.startsWith("@/")) return [{ spec, target: path.join(ROOT, "src", spec.slice(2)) }];
    return spec.startsWith(".") ? [{ spec, target: path.resolve(path.dirname(file), spec) }] : [];
  });
}

const outsideCopySet = (target: string) => target.startsWith(SRC) && !target.startsWith(RUNTIME_SRC);

function runtimeImportsOutsideCopySet(file: string, source: string): string[] {
  return runtimeImports(file, source).filter((i) => outsideCopySet(i.target)).map((i) => i.spec);
}

function resolveFile(target: string): string | undefined {
  const stem = target.replace(/\.js$/, "");
  return [target, ...[".ts", ".tsx", ".mts", ".js", ".mjs", "/index.ts", "/index.tsx"].map((end) => stem + end)]
    .find((f) => existsSync(f) && statSync(f).isFile());
}

/** Every import that leaves the copy set, from `start` through all it reaches. */
function offendersFrom(start: string[]): { offenders: string[]; seen: Set<string> } {
  const seen = new Set<string>();
  const offenders: string[] = [];
  const queue = [...start];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    for (const { spec, target } of runtimeImports(file, readFileSync(file, "utf8"))) {
      if (outsideCopySet(target)) offenders.push(`${path.relative(ROOT, file)} -> ${spec}`);
      else {
        const next = resolveFile(target);
        if (next) queue.push(next);
      }
    }
  }
  return { offenders: offenders.sort(), seen };
}

test("everything the server loads stays inside the image's copy set (server/, src/lib/)", () => {
  const { offenders, seen } = offendersFrom(serverFiles(SERVER));
  assert.deepEqual(offenders, []);
  assert.ok([...seen].some((f) => f.startsWith(RUNTIME_SRC)), "should follow imports into src/lib");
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
