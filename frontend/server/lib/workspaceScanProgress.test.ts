import assert from "node:assert/strict";
import test from "node:test";
import { porcelainPaths } from "./gitPorcelain";
import { mapLimit } from "./mapLimit";
import { activeScans, beginScan } from "./workspaceScanProgress";

test("porcelainPaths reads entry paths and skips headers", () => {
  const out = [
    "# branch.oid abc",
    "# branch.head main",
    "# branch.ab +1 -0",
    "1 .M N... 100644 100644 100644 aaa bbb src/a file.ts",
    "u UU N... 100644 100644 100644 100644 h1 h2 h3 conflicted.txt",
    "? new dir/",
    "",
  ].join("\n");
  assert.deepEqual(porcelainPaths(out), ["src/a file.ts", "conflicted.txt", "new dir/"]);
});

test("scan progress is visible while running and removed when it ends", () => {
  const scan = beginScan("status", "Listing worktrees");
  scan.set({ phase: "Scanning", total: 3, label: "bawthub" });
  scan.step();
  scan.step("llm-bawt");
  const [seen] = activeScans().filter((entry) => entry.kind === "status");
  assert.equal(seen.phase, "Scanning");
  assert.equal(seen.label, "llm-bawt");
  assert.equal(seen.done, 2);
  assert.equal(seen.total, 3);
  assert.equal(scan.total(), 3);
  seen.done = 99; // callers get copies
  assert.equal(activeScans().find((entry) => entry.id === seen.id)?.done, 2);
  scan.end();
  assert.equal(activeScans().some((entry) => entry.id === seen.id), false);
});

test("mapLimit keeps order and caps concurrency", async () => {
  let running = 0;
  let peak = 0;
  const out = await mapLimit([5, 1, 3, 2, 4], 2, async (value) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, value));
    running -= 1;
    return value * 10;
  });
  assert.deepEqual(out, [50, 10, 30, 20, 40]);
  assert.equal(peak, 2);
});
