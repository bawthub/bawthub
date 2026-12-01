import assert from "node:assert/strict";
import test from "node:test";

import type { ChangedFileEntry, ChangedFilesSummary } from "./types";
import {
  buildChangedFileGroups,
  buildReposHref,
  MAX_REPOS_SCOPE_TURNS,
  displayPathForChangedFile,
} from "./fileTree";

function entry(overrides: Partial<ChangedFileEntry> = {}): ChangedFileEntry {
  return {
    turn_id: "turn-1",
    repo_key: "workspace",
    repo_label: "bawthub",
    path: "frontend/src/app.tsx",
    change_kind: "modified",
    additions: 2,
    deletions: 1,
    binary: false,
    truncated: false,
    has_content: true,
    ...overrides,
  };
}

function summary(files: ChangedFileEntry[]): ChangedFilesSummary {
  return {
    turn_id: "turn-1",
    files,
    total_files: files.length,
    total_additions: 2,
    total_deletions: 1,
  };
}

test("displayPathForChangedFile preserves relative paths", () => {
  assert.equal(displayPathForChangedFile(entry()), "frontend/src/app.tsx");
  assert.equal(displayPathForChangedFile(entry({ path: "src\\nested\\file.ts" })), "src/nested/file.ts");
});

test("displayPathForChangedFile strips absolute and home-relative paths through the repo root", () => {
  assert.equal(
    displayPathForChangedFile(entry({ path: "/home/example/dev/bawthub/frontend/src/app.tsx" })),
    "frontend/src/app.tsx",
  );
  assert.equal(
    displayPathForChangedFile(entry({ path: "~/dev/bawthub/frontend/src/app.tsx" })),
    "frontend/src/app.tsx",
  );
});

test("displayPathForChangedFile uses a concise deterministic absolute fallback", () => {
  assert.equal(
    displayPathForChangedFile(entry({ repo_label: "other", path: "/tmp/generated/result.txt" })),
    "generated/result.txt",
  );
});

test("buildChangedFileGroups isolates trees by repository key", () => {
  const files = [
    entry({ repo_key: "one", repo_label: "alpha", path: "src/a.ts" }),
    entry({ repo_key: "two", repo_label: "beta", path: "src/a.ts" }),
  ];
  const groups = buildChangedFileGroups(files);
  assert.deepEqual(groups.map(({ key, label }) => ({ key, label })), [
    { key: "one::alpha", label: "alpha" },
    { key: "two::beta", label: "beta" },
  ]);
  for (const group of groups) {
    assert.equal(group.tree.length, 1);
    assert.equal(group.tree[0].type, "directory");
    if (group.tree[0].type !== "directory") throw new Error("Expected src directory");
    assert.equal(group.tree[0].path, "src");
    assert.equal(group.tree[0].fileCount, 1);
    assert.equal(group.tree[0].children[0].type, "file");
  }
  const root = groups[0].tree[0];
  assert.ok(root.type === "directory" && root.children[0].type === "file");
  assert.equal(root.children[0].file.entry, files[0]);
});

test("buildChangedFileGroups shares compact nested branches and descendant counts", () => {
  const group = buildChangedFileGroups([
    entry({ path: "frontend/src/app/(app)/(dashboard)/repos/fileTree.ts" }),
    entry({ path: "frontend/src/app/(app)/(dashboard)/repos/page.tsx" }),
    entry({ path: "frontend/src/app/chat/ChangedFilesRow.tsx" }),
    entry({ path: "README.md" }),
  ])[0];

  const root = group.tree[0];
  assert.ok(root.type === "directory");
  assert.equal(root.name, "frontend/src/app");
  assert.equal(root.path, "frontend/src/app");
  assert.equal(root.fileCount, 3);
  assert.deepEqual(root.children.map((node) => node.type === "directory"
    ? [node.name, node.path, node.fileCount]
    : node.file.path), [
    ["(app)/(dashboard)/repos", "frontend/src/app/(app)/(dashboard)/repos", 2],
    ["chat", "frontend/src/app/chat", 1],
  ]);
  const readme = group.tree[1];
  assert.ok(readme.type === "file");
  assert.equal(readme.file.path, "README.md");
});

test("buildChangedFileGroups preserves rename metadata and duplicate basenames", () => {
  const files = [
    entry({ path: "src/a/index.ts", old_path: "src/old/index.ts", change_kind: "renamed" }),
    entry({ path: "tests/index.ts" }),
  ];
  const group = buildChangedFileGroups(files)[0];
  assert.equal(group?.files[0]?.entry.old_path, "src/old/index.ts");
  assert.deepEqual(group?.files.map((file) => file.path), ["src/a/index.ts", "tests/index.ts"]);
});

test("buildReposHref scopes a turn card to its own turn", () => {
  const url = new URL(buildReposHref(summary([entry()])), "https://example.test");
  assert.equal(url.pathname, "/repos");
  assert.equal(url.searchParams.get("scope"), "turn");
  assert.deepEqual(url.searchParams.getAll("turn"), ["turn-1"]);
});

test("buildReposHref scopes a conversation card to its newest turns, capped", () => {
  const turnIds = Array.from({ length: MAX_REPOS_SCOPE_TURNS + 5 }, (_, i) => `turn-${i}`);
  const url = new URL(buildReposHref({ ...summary([entry()]), turn_ids: turnIds }), "https://example.test");
  const turns = url.searchParams.getAll("turn");
  assert.equal(turns.length, MAX_REPOS_SCOPE_TURNS);
  assert.equal(turns.at(-1), `turn-${MAX_REPOS_SCOPE_TURNS + 4}`);
});

test("buildReposHref without a turn deep-links a single repo to its first text diff", () => {
  const href = buildReposHref({ ...summary([
    entry({ path: "asset.png", binary: true, has_content: false }),
    entry({ path: "/home/example/dev/bawthub/src/main.ts" }),
  ]), turn_id: "" });
  const url = new URL(href, "https://example.test");
  assert.equal(url.pathname, "/repos");
  assert.equal(url.searchParams.get("repo"), "bawthub");
  assert.equal(url.searchParams.get("file"), "src/main.ts");
});

test("buildReposHref without a turn falls back to the workspace for multiple repos", () => {
  assert.equal(buildReposHref({ ...summary([
    entry({ repo_key: "one", repo_label: "alpha" }),
    entry({ repo_key: "two", repo_label: "beta" }),
  ]), turn_id: "" }), "/repos");
});

test("TASK-1275: resolved rows group by repo id with workspaces nested, never as separate repos", () => {
  const canonical = entry({
    repo_key: "canonical:repo-hub", repo_label: "bawthub", path: "/home/example/dev/bawthub/frontend/x.ts",
    identity_status: "resolved", workspace_repo_id: "repo-hub", workspace_id: "canonical:repo-hub",
    workspace_kind: "canonical", repo_relative_path: "frontend/x.ts", git_branch: "main",
  });
  const isolated = entry({
    repo_key: "ws-1", repo_label: ".caid-wt", path: "/repos/.wt/caid-bawthub/frontend/x.ts",
    identity_status: "resolved", workspace_repo_id: "repo-hub", workspace_id: "ws-1",
    workspace_kind: "isolated", repo_relative_path: "frontend/x.ts", git_branch: "task-1275",
  });
  const groups = buildChangedFileGroups([canonical, isolated]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].workspaces.map((ws) => [ws.workspaceId, ws.kind, ws.files.length]),
    [["canonical:repo-hub", "canonical", 1], ["ws-1", "isolated", 1]]);
  assert.deepEqual(groups[0].files.map((file) => file.path), ["frontend/x.ts", "frontend/x.ts"]);
  const tree = groups[0].tree[0];
  assert.ok(tree.type === "directory");
  assert.equal(tree.fileCount, 2);
  assert.deepEqual(tree.children.map((node) => node.type === "file" && node.file.entry), [canonical, isolated]);
  assert.equal(canonical.path, "/home/example/dev/bawthub/frontend/x.ts");
  assert.equal(isolated.path, "/repos/.wt/caid-bawthub/frontend/x.ts");
});

test("TASK-1275: legacy and unresolved rows are never treated as canonical", () => {
  const legacy = entry({ workspace_repo_id: "repo-hub", workspace_id: "canonical:repo-hub" });
  const unresolved = entry({ identity_status: "unresolved", repo_label: ".byte-1233w" });
  const groups = buildChangedFileGroups([legacy, unresolved]);
  assert.equal(groups.length, 2);
  assert.ok(groups.every((group) => group.workspaces.length === 0));
});

test("TASK-1275: isolated-only rows never use the worktree directory as the repository label", () => {
  const isolated = entry({
    repo_key: "ws-1", repo_label: ".caid-wt", identity_status: "resolved", workspace_repo_id: "repo-hub",
    workspace_id: "ws-1", workspace_kind: "isolated", repo_relative_path: "frontend/x.ts",
  });
  assert.equal(buildChangedFileGroups([isolated])[0].label, "repo-hub");
  assert.equal(buildChangedFileGroups([{ ...isolated, workspace_repo_name: "bawthub" }])[0].label, "bawthub");
  const canonical = { ...isolated, repo_key: "canonical:repo-hub", repo_label: "bawthub",
    workspace_id: "canonical:repo-hub", workspace_kind: "canonical" as const };
  assert.equal(buildChangedFileGroups([isolated, canonical])[0].label, "bawthub");
});
