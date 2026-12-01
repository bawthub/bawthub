import assert from "node:assert/strict";
import test from "node:test";

import type { RepoFileEntry } from "./api";
import { buildRepoFileTree } from "./fileTree";

function file(path: string, staged = false): RepoFileEntry {
  return {
    path,
    status: "M",
    staged,
    submodule: false,
    added: 1,
    deleted: 1,
  };
}

test("buildRepoFileTree nests files under each path segment", () => {
  assert.deepEqual(buildRepoFileTree([
    file("docker-compose.yml"),
    file("src/agent_bridge/changed_files.py"),
    file("src/agent_bridge/events.py"),
    file("tests/test_changed_files.py"),
  ]), [
    { type: "file", file: file("docker-compose.yml") },
    {
      type: "directory",
      name: "src",
      path: "src",
      fileCount: 2,
      children: [
        {
          type: "directory",
          name: "agent_bridge",
          path: "src/agent_bridge",
          fileCount: 2,
          children: [
            { type: "file", file: file("src/agent_bridge/changed_files.py") },
            { type: "file", file: file("src/agent_bridge/events.py") },
          ],
        },
      ],
    },
    {
      type: "directory",
      name: "tests",
      path: "tests",
      fileCount: 1,
      children: [
        { type: "file", file: file("tests/test_changed_files.py") },
      ],
    },
  ]);
});

test("buildRepoFileTree preserves duplicate paths with different staged states", () => {
  const working = file("src/shared.ts");
  const staged = file("src/shared.ts", true);
  const tree = buildRepoFileTree([staged, working]);

  assert.equal(tree[0]?.type, "directory");
  if (tree[0]?.type !== "directory") return;
  assert.equal(tree[0].fileCount, 2);
  assert.deepEqual(tree[0].children, [
    { type: "file", file: staged },
    { type: "file", file: working },
  ]);
});
