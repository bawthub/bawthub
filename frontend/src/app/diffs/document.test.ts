import assert from "node:assert/strict";
import test from "node:test";
import {
  diffEntryId,
  documentSignature,
  documentTotals,
  estimateSectionHeight,
  filterDiffEntryGroups,
  groupDiffEntries,
  nearestSurvivingId,
  type DiffDocumentEntry,
} from "./document";

const entry = (id: string, overrides: Partial<DiffDocumentEntry> = {}): DiffDocumentEntry => ({
  id,
  repoKey: "r1",
  repoLabel: "bawthub",
  path: `src/${id}.ts`,
  oldPath: null,
  changeKind: "modified",
  additions: 2,
  deletions: 1,
  source: { kind: "workspace", repoId: "r1", staged: false, untracked: false },
  sourceLabel: "Live working tree",
  groupKey: "r1",
  groupLabel: "bawthub",
  hasContent: true,
  binary: false,
  truncated: false,
  content: null,
  ...overrides,
});

test("ids are opaque per source and never collide on separator characters", () => {
  const a = diffEntryId("snapshot", ["t1", "repo", "a|b", "v1"]);
  const b = diffEntryId("snapshot", ["t1", "repo|a", "b", "v1"]);
  assert.notEqual(a, b);
  assert.notEqual(diffEntryId("snapshot", ["x"]), diffEntryId("workspace", ["x"]));
});

test("totals keep unknown counts unknown rather than guessing", () => {
  const totals = documentTotals([entry("a"), entry("b", { additions: null, deletions: null })]);
  assert.deepEqual(totals, { files: 2, additions: 2, deletions: 1, unknownCounts: 1 });
});

test("groups follow document order and keep global positions", () => {
  const groups = groupDiffEntries([
    entry("a"),
    entry("b", { groupKey: "r2", groupLabel: "llm-bawt" }),
    entry("c"),
  ]);
  assert.deepEqual(groups.map((group) => group.label), ["bawthub", "llm-bawt"]);
  assert.deepEqual(groups[0].items.map((item) => item.index), [0, 2]);
});

test("navigator filter matches path, old path and snapshot label only in the navigator", () => {
  const entries = [
    entry("a", { oldPath: "legacy/old.ts" }),
    entry("b", { snapshotLabel: "Turn 2 · 10:04" }),
    entry("c"),
  ];
  const groups = groupDiffEntries(entries);
  assert.deepEqual(filterDiffEntryGroups(groups, "legacy")[0].items.map((i) => i.entry.id), ["a"]);
  assert.deepEqual(filterDiffEntryGroups(groups, "turn 2")[0].items.map((i) => i.entry.id), ["b"]);
  assert.equal(filterDiffEntryGroups(groups, "nomatch").length, 0);
  assert.equal(filterDiffEntryGroups(groups, "  ").length, 1);
  assert.equal(entries.length, 3, "filtering never mutates the document");
});

test("removed anchor falls back to next survivor, then previous", () => {
  const order = ["a", "b", "c", "d"];
  assert.equal(nearestSurvivingId(order, new Set(["a", "b", "c", "d"]), "b"), "b");
  assert.equal(nearestSurvivingId(order, new Set(["a", "d"]), "b"), "d");
  assert.equal(nearestSurvivingId(order, new Set(["a"]), "c"), "a");
  assert.equal(nearestSurvivingId(order, new Set(), "c"), null);
  assert.equal(nearestSurvivingId(order, new Set(["a"]), "zz"), null);
});

test("placeholder estimates stay bounded for huge and unknown files", () => {
  const huge = estimateSectionHeight(entry("h", { additions: 9000, deletions: 10, content: { queryKey: ["x"], fetch: async () => ({ oldText: "", newText: "", binary: false, truncated: false }), staleTime: 0 } }));
  assert.ok(huge < 300, "huge diffs estimate the collapsed gate, not 9k lines");
  assert.ok(estimateSectionHeight(entry("b", { binary: true })) < 200);
});

test("signature ignores content-handle identity but tracks rendered fields", () => {
  const handle = () => ({ queryKey: ["k", 1], fetch: async () => ({ oldText: "", newText: "", binary: false, truncated: false }), staleTime: 0 });
  const a = [entry("a", { content: handle() })];
  const b = [entry("a", { content: handle() })];
  assert.equal(documentSignature(a), documentSignature(b));
  assert.notEqual(documentSignature(a), documentSignature([entry("a", { content: handle(), additions: 9 })]));
});
