import assert from "node:assert/strict";
import test from "node:test";
import type { TaskCommitFile } from "@/lib/wire/tasks";
import { commitFiles } from "./commitSet";

const file = (path: string, ...hashes: string[]) => ({
  path, oldPath: null, changeKind: "modified", additions: 1, deletions: 0, includesOtherCommits: false,
  commits: hashes.map((hash) => ({ hash, path })),
}) as unknown as TaskCommitFile;

test("a path listed once per commit names each row's commit; a path listed once names none", () => {
  const rows = commitFiles("repo", { files: [file("a.ts", "aaaa"), file("b.ts", "aaaa", "bbbb"), file("a.ts", "bbbb"), file("a.ts", "cccc")] });
  assert.deepEqual(rows.map((row) => [row.path, row.commit]), [["a.ts", "aaaa"], ["b.ts", undefined], ["a.ts", "bbbb"], ["a.ts", "cccc"]]);
  assert.equal(new Set(rows.map((row) => row.id)).size, 4);
});
