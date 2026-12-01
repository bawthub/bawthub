import assert from "node:assert/strict";
import test from "node:test";
import { aggregateLiveChangedFiles, type LiveChangedFilesTurn } from "./liveChangedFiles";
import type { ChangedFilesSummary } from "./types";

function summary(
  turnId: string,
  path: string,
  additions: number,
  deletions: number,
): ChangedFilesSummary {
  return {
    turn_id: turnId,
    files: [{
      turn_id: turnId,
      repo_key: "repo",
      repo_label: "bawthub",
      path,
      change_kind: "modified",
      additions,
      deletions,
      binary: false,
      truncated: false,
      has_content: true,
    }],
    total_files: 1,
    total_additions: additions,
    total_deletions: deletions,
  };
}

test("returns null without live changed files", () => {
  assert.equal(aggregateLiveChangedFiles(undefined), null);
  assert.equal(aggregateLiveChangedFiles({}), null);
});

test("combines concurrent turn summaries without losing turn-scoped diff ids", () => {
  const turns: Record<string, LiveChangedFilesTurn> = {
    "turn-b": { summary: summary("turn-b", "b.ts", 3, 1), updatedAt: 20 },
    "turn-a": { summary: summary("turn-a", "a.ts", 2, 4), updatedAt: 10 },
  };

  const result = aggregateLiveChangedFiles(turns);
  assert.ok(result);
  assert.deepEqual(result.files.map((file) => [file.turn_id, file.path]), [
    ["turn-a", "a.ts"],
    ["turn-b", "b.ts"],
  ]);
  assert.equal(result.total_files, 2);
  assert.equal(result.total_additions, 5);
  assert.equal(result.total_deletions, 5);
});

test("uses each turn's latest cumulative summary exactly once", () => {
  const cumulative = summary("turn-a", "a.ts", 5, 2);
  cumulative.files.push({ ...cumulative.files[0], path: "b.ts" });
  cumulative.total_files = 2;

  const result = aggregateLiveChangedFiles({
    "turn-a": { summary: cumulative, updatedAt: 30 },
  });

  assert.ok(result);
  assert.equal(result.total_files, 2);
  assert.equal(result.total_additions, 5);
  assert.equal(result.total_deletions, 2);
});
