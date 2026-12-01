import assert from "node:assert/strict";
import test from "node:test";
import { buildPathTree } from "@/app/diffs/pathTree";
import { describeChangeSummary, summarizeChanges, summarizeTreeNode } from "./changeSummary";

test("summarizes files and line deltas, tracking files without counts", () => {
  const summary = summarizeChanges([
    { added: 12, deleted: 0 },
    { added: 3, deleted: 7 },
    { added: null, deleted: null },
  ]);
  assert.deepEqual(summary, { files: 3, added: 15, deleted: 7, uncounted: 1 });
  assert.equal(describeChangeSummary(summary), "3 files · +15 −7 lines · 1 without line counts");
});

test("directory summaries include every nested file", () => {
  const tree = buildPathTree([
    { path: "docs/a.md", added: 2, deleted: 1 },
    { path: "docs/deep/b.md", added: 5, deleted: 0 },
    { path: "src/c.ts", added: 1, deleted: 1 },
  ]);
  const docs = tree.find((node) => node.type === "directory" && node.name === "docs");
  assert.ok(docs);
  assert.deepEqual(summarizeTreeNode(docs), { files: 2, added: 7, deleted: 1, uncounted: 0 });
});

test("all-uncounted sections omit the line delta", () => {
  assert.equal(describeChangeSummary(summarizeChanges([{ added: null, deleted: null }])), "1 file · 1 without line counts");
});
