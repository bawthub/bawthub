import assert from "node:assert/strict";
import test from "node:test";
import { buildAggregateDecisionRequest, buildDecisionRequest } from "./buildDecisionPrompt";
import { workspaceCommitSummary } from "./workspaceCommitPreview";
import type { WorkspaceFile, WorkspaceGroup } from "@/lib/repoWorkspace";

const file: WorkspaceFile = {
  repoId: "r1", repoKey: "one", repoName: "one", repoPath: "/repos/one",
  path: "src/current.ts", origPath: "src/old.ts", status: "R", staged: false,
  submodule: false, added: 12, deleted: 3,
};
const group: WorkspaceGroup = { id: "turn:one", kind: "turn", title: "Turn one", fileKeys: [], repoIds: ["r1"] };

test("preview separates editable instructions from complete machine-readable evidence", () => {
  const input = { action: "commit-turn" as const, group, fingerprint: "exact-fingerprint", files: [file], attributionByKey: {} };
  const request = buildDecisionRequest(input);
  assert.match(request.variables.scope, /Repository: one\n- src\/current.ts \(unstaged\)/);
  assert.equal(request.variables.fingerprint, "exact-fingerprint");
  assert.equal(request.templateKey, "repos.workspace.commit_turn");
  assert.doesNotMatch(request.variables.scope, /Structured scope/);
  const evidence = JSON.parse(request.evidence.slice("Structured scope:\n".length));
  assert.equal(evidence[0].path, file.path);
  assert.equal(evidence[0].ownership, "unattributed");
});

test("aggregate preview preserves repository identity, staged halves and group context", () => {
  const files = [file, { ...file, staged: true }, { ...file, repoId: "r2", repoName: "two" }];
  const request = buildAggregateDecisionRequest({ groups: [group], fingerprint: "fp", files, attributionByKey: {} });
  assert.match(request.variables.heading, /Turn one/);
  assert.match(request.variables.scope, /Repository: two/);
  assert.match(request.variables.scope, /\(staged\)/);
  assert.match(request.variables.scope, /\(unstaged\)/);
  assert.equal(request.templateKey, "repos.workspace.commit_aggregate");
  assert.equal(JSON.parse(request.evidence.slice("Structured scope:\n".length)).length, 3);
});

test("display adapter copies statistics and rename paths without inventing turn provenance", () => {
  const summary = workspaceCommitSummary([file, { ...file, repoId: "r2", repoName: "two", added: null, deleted: null }]);
  assert.equal(summary.total_files, 2);
  assert.equal(summary.total_additions, 12);
  assert.equal(summary.total_deletions, 3);
  assert.equal(summary.files[0].old_path, "src/old.ts");
  assert.equal(summary.files[1].repo_key, "r2");
  assert.equal(summary.files[0].turn_id, "");
  assert.equal(summary.files[0].has_content, false);
  assert.equal(summary.files[0].in_repo, true);
  file.added = 25;
  assert.equal(summary.files[0].additions, 12);
  file.added = 12;
});
