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
  assert.deepEqual(summary, { files: 3, diffs: 3, added: 15, deleted: 7, uncounted: 1 });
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
  assert.deepEqual(summarizeTreeNode(docs), { files: 2, diffs: 2, added: 7, deleted: 1, uncounted: 0 });
});

test("all-uncounted sections omit the line delta", () => {
  assert.equal(describeChangeSummary(summarizeChanges([{ added: null, deleted: null }])), "1 file · 1 without line counts");
});

test("a file staged and changed again is one file with both parts' lines", () => {
  const parts = [{ repoId: "one", path: "a.ts", added: 2, deleted: 0 }, { repoId: "one", path: "a.ts", added: 1, deleted: 1 }];
  assert.deepEqual(summarizeChanges(parts), { files: 1, diffs: 2, added: 3, deleted: 1, uncounted: 0 });
  assert.equal(describeChangeSummary(summarizeChanges(parts)), "1 file · 2 diffs · +3 −1 lines");
  assert.equal(summarizeChanges([...parts, { ...parts[0], repoId: "two" }]).files, 2, "the same path in another copy is another file");
});
