import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceFile, WorkspaceGroup } from "@/lib/repoWorkspace";
import { writableGroup } from "./writableGroup";

function file(repoId: string, path: string, readOnly = false): WorkspaceFile {
  return {
    repoId, repoKey: repoId, repoName: repoId, repoPath: repoId, path, staged: false,
    status: "M", submodule: false, added: 1, deleted: 0, readOnly,
  } as WorkspaceFile;
}

const filesByKey: Record<string, WorkspaceFile> = {
  a: file("repo1", "a.ts"),
  b: file("repo1", "b.ts"),
  w: file("wt-repo1-0123456789abcdef", "w.ts", true),
};

function group(fileKeys: string[], repoIds: string[]): WorkspaceGroup {
  return { id: "g", kind: "bot", title: "g", fileKeys, repoIds, botIds: ["al"] };
}

test("a group mixing writable and read-only files keeps its action for the writable files (TASK-1837)", () => {
  const result = writableGroup(group(["a", "w", "b"], ["repo1", "wt-repo1-0123456789abcdef"]), filesByKey);
  assert.ok(result);
  assert.deepEqual(result.group.fileKeys, ["a", "b"]);
  assert.deepEqual(result.group.repoIds, ["repo1"]);
  assert.deepEqual(result.files.map((entry) => entry.path), ["a.ts", "b.ts"]);
});

test("an all-read-only group has no action; an all-writable group is returned unchanged", () => {
  assert.equal(writableGroup(group(["w"], ["wt-repo1-0123456789abcdef"]), filesByKey), null);
  const whole = group(["a", "b"], ["repo1"]);
  assert.equal(writableGroup(whole, filesByKey)?.group, whole);
});
