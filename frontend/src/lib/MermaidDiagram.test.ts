import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { anchoredScrollDelta, clampZoom, openingZoom } from "./MermaidDiagram";

test("a full-screen diagram opens fitted to the screen, never below 50% or above 100%", () => {
  const phone = { w: 358, h: 756 };
  // Large: too wide, then too tall, each rounded down to a whole percent.
  assert.equal(openingZoom({ w: 500, h: 400 }, phone), 0.71);
  assert.equal(openingZoom({ w: 300, h: 1000 }, phone), 0.75);
  // Very large: stops at 50%.
  assert.equal(openingZoom({ w: 3000, h: 400 }, phone), 0.5);
  // Small, exact fit, and not measurable: 100%.
  assert.equal(openingZoom({ w: 200, h: 100 }, phone), 1);
  assert.equal(openingZoom(phone, phone), 1);
  assert.equal(openingZoom({ w: 0, h: 0 }, phone), 1);
});

test("zoom keeps the point under the pointer fixed", () => {
  // Pointer at 25%/50% of a 400x200 box; zoom doubles it around its origin.
  const before = { left: 100, top: 100, width: 400, height: 200 };
  const after = { left: 100, top: 100, width: 800, height: 400 };
  const { dx, dy } = anchoredScrollDelta(before, after, { x: 200, y: 200 });
  // The point moved from (200,200) to (300,300): scroll by +100,+100.
  assert.deepEqual({ dx, dy }, { dx: 100, dy: 100 });
});

test("zoom is clamped to the supported range", () => {
  assert.equal(clampZoom(0.01), 0.25);
  assert.equal(clampZoom(10), 4);
  assert.equal(clampZoom(1.3), 1.3);
});

test("mermaid wraps long labels under browser zoom (patched width check)", () => {
  // Upstream compares getBoundingClientRect().width === 200 exactly, which
  // fails at 110% zoom (199.99999999999997), leaving labels clipped on one
  // line. The patch also accepts the unzoomed offsetWidth.
  const require = createRequire(import.meta.url);
  const pkgDir = dirname(require.resolve("mermaid/package.json"));
  // The app imports the "import" entry, which loads dist/chunks/mermaid.core.
  const chunkDir = join(pkgDir, "dist", "chunks", "mermaid.core");
  const src = readdirSync(chunkDir)
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => readFileSync(join(chunkDir, name), "utf8"))
    .find((s) => s.includes('div.style("white-space", "break-spaces")'));
  assert.ok(src, "mermaid label wrapping code not found; re-check the patch on upgrade");
  assert.match(src, /offsetWidth >= width/);
});
