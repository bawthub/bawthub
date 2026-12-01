import assert from "node:assert/strict";
import test from "node:test";
import { buildScopedCommitScope, renderScopedCommitPrompt } from "./commitPrompt";
import type { ChangedFilesSummary } from "./types";

const summary: ChangedFilesSummary = {
  turn_id: "turn-1",
  total_files: 3,
  total_additions: 12,
  total_deletions: 2,
  files: [
    {
      turn_id: "turn-1",
      repo_key: "/home/example/dev/bawthub",
      repo_label: "bawthub",
      path: "/home/example/dev/bawthub/frontend/src/app/chat/ChangedFilesRow.tsx",
      change_kind: "modified",
      additions: 10,
      deletions: 2,
      binary: false,
      truncated: false,
      has_content: true,
    },
    {
      turn_id: "turn-1",
      repo_key: "/home/example/dev/bawthub",
      repo_label: "bawthub",
      path: "/home/example/dev/bawthub/frontend/src/app/chat/ChangedFilesRow.tsx",
      change_kind: "modified",
      additions: 1,
      deletions: 0,
      binary: false,
      truncated: false,
      has_content: true,
    },
    {
      turn_id: "turn-1",
      repo_key: "/home/example/dev/llm-bawt",
      repo_label: "llm-bawt",
      path: "src/llm_bawt/api.py",
      change_kind: "modified",
      additions: 1,
      deletions: 0,
      binary: false,
      truncated: false,
      has_content: true,
    },
  ],
};

test("buildScopedCommitScope names each repository and deduplicates display paths", () => {
  const scope = buildScopedCommitScope(summary);

  assert.match(scope, /Repository: bawthub/);
  assert.match(scope, /- frontend\/src\/app\/chat\/ChangedFilesRow\.tsx/);
  assert.equal(scope.match(/ChangedFilesRow\.tsx/g)?.length, 1);
  assert.match(scope, /Repository: llm-bawt/);
});

test("buildScopedCommitScope excludes sensitive metadata-only rows (TASK-2393)", () => {
  const base = summary.files[2];
  const scope = buildScopedCommitScope({
    ...summary,
    files: [
      base,
      { ...base, path: ".env", additions: null, deletions: null, truncated: true, has_content: false, sensitive: true },
    ],
  });
  assert.match(scope, /src\/llm_bawt\/api\.py/);
  assert.doesNotMatch(scope, /\.env/);
});

test("buildScopedCommitScope marks command-observed paths (TASK-1218)", () => {
  const scope = buildScopedCommitScope({
    ...summary,
    files: [{ ...summary.files[2], path: "src/llm_bawt/cli.py", provenance: "command_observation" }],
  });

  assert.match(scope, /^- src\/llm_bawt\/cli\.py$/m);
  assert.match(scope, /^Observed via shell command, not an Edit\/Write tool: src\/llm_bawt\/cli\.py$/m);
});

test("renderScopedCommitPrompt sends runtime scope and returns the catalog-rendered body", async () => {
  let requestedUrl = "";
  let requestedBody = "";
  const request = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestedUrl = String(input);
    requestedBody = String(init?.body ?? "");
    return new Response(JSON.stringify({
      valid: true,
      rendered_preview: "server-owned commit instructions",
      errors: [],
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const prompt = await renderScopedCommitPrompt(summary, request);

  assert.equal(prompt, "server-owned commit instructions");
  assert.match(requestedUrl, /chat\.scoped_commit\/preview\?scope_type=global$/);
  const payload = JSON.parse(requestedBody) as {
    required_vars: string[];
    variables: { scope: string };
  };
  assert.deepEqual(payload.required_vars, ["scope"]);
  assert.match(payload.variables.scope, /Repository: bawthub/);
  assert.match(payload.variables.scope, /Repository: llm-bawt/);
});

test("renderScopedCommitPrompt fails closed when the catalog cannot render", async () => {
  const request = (async () => new Response(JSON.stringify({
    valid: false,
    rendered_preview: null,
    errors: ["Missing preview variable: scope"],
  }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })) as typeof fetch;

  await assert.rejects(
    renderScopedCommitPrompt(summary, request),
    /Missing preview variable: scope/,
  );
});

test("TASK-1275: commit scope partitions resolved files per workspace", () => {
  const base = { turn_id: "t", change_kind: "modified", binary: false, truncated: false, has_content: true,
    repo_label: "bawthub", identity_status: "resolved" as const, workspace_repo_id: "repo-hub",
    repo_relative_path: "frontend/x.ts" };
  const scope = buildScopedCommitScope({
    turn_id: "t", total_files: 2, total_additions: 0, total_deletions: 0,
    files: [
      { ...base, repo_key: "canonical:repo-hub", path: "/a/bawthub/frontend/x.ts",
        workspace_id: "canonical:repo-hub", workspace_kind: "canonical" },
      { ...base, repo_key: "ws-1", path: "/b/wt/frontend/x.ts", workspace_id: "ws-1",
        workspace_kind: "isolated", git_branch: "task-1275" },
    ],
  });
  assert.equal(scope, [
    "Repository: bawthub", "Workspace: canonical checkout", "- frontend/x.ts",
    "Repository: bawthub", "Workspace: isolated ws-1 (branch task-1275)", "- frontend/x.ts",
  ].join("\n"));
});
