import assert from "node:assert/strict";
import test from "node:test";
import { projectTreeFiles } from "./treeProjection";

const base = { status: "M", staged: false, submodule: false, added: 1, deleted: 0 };

test("cross-repo tree roots are display-only and preserve original selection paths", () => {
  const files = [
    { ...base, repoId: "a", repoName: "bawthub", path: "src/same.ts" },
    { ...base, repoId: "b", repoName: "llm-bawt", path: "src/same.ts" },
  ];
  const projected = projectTreeFiles(files, {
    includeRepoRoot: true,
    getIdentityKey: (file) => `${file.repoId}:${file.path}`,
    getRepoName: (file) => file.repoName,
  });

  assert.deepEqual(projected.map((file) => file.path), [
    "bawthub/src/same.ts",
    "llm-bawt/src/same.ts",
  ]);
  assert.deepEqual(projected.map((file) => file.originalFile.path), [
    "src/same.ts",
    "src/same.ts",
  ]);
  assert.notEqual(projected[0].identityKey, projected[1].identityKey);
});
