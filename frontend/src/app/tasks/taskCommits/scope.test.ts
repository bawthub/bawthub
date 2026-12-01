import assert from "node:assert/strict";
import test from "node:test";
import type { TaskChangedFileEntry, TaskConversationContext } from "@/app/tasks/taskContext/api";
import type { TaskCommitsRepo } from "./api";
import { classifyTaskTurnFiles } from "./scope";

const TASK_HASH = "a".repeat(40);
const OTHER_HASH = "b".repeat(40);

function file(path: string, overrides: Partial<TaskChangedFileEntry> = {}): TaskChangedFileEntry {
  return {
    turn_id: "turn-1",
    repo_key: "bawthub",
    repo_label: "bawthub",
    path: `/repo/${path}`,
    old_path: null,
    change_kind: "modified",
    additions: 1,
    deletions: 0,
    binary: false,
    truncated: false,
    has_content: true,
    content_type: null,
    ...overrides,
  };
}

function context(files: TaskChangedFileEntry[]): TaskConversationContext {
  return {
    task: { shortId: "TASK-1556" },
    continuationSessionId: null,
    partial: false,
    failures: [],
    sessions: [{
      sessionId: "s1",
      botId: "vex",
      isPrimary: true,
      linkedAt: "2026-10-27T00:00:00.000Z",
      lastUsedAt: "2026-10-27T00:00:00.000Z",
      turns: [{
        turnId: "turn-1",
        linkedAt: "2026-10-27T00:00:00.000Z",
        associationStatus: "unique",
        ambiguousTaskRefs: [],
        changedFilesStatus: "available",
        turnIdMismatch: false,
        changedFiles: {
          turn_id: "turn-1",
          files,
          total_files: files.length,
          total_additions: files.length,
          total_deletions: 0,
        },
      }],
    }],
  };
}

const repos: TaskCommitsRepo[] = [{
  repoId: "r1",
  repoName: "bawthub",
  branch: "main",
  truncated: false,
  commits: [{ hash: TASK_HASH, subject: "TASK-1556 feat: x", committedAt: "2026-10-27T01:00:00Z", pushed: true }],
  files: [{
    path: "src/shared.ts",
    oldPath: "src/old-shared.ts",
    changeKind: "renamed",
    includesOtherCommits: false,
    additions: 0,
    deletions: 0,
    commits: [{ hash: TASK_HASH, path: "src/shared.ts", oldPath: "src/old-shared.ts", status: "R", additions: 0, deletions: 0 }],
  }],
}];

const committed = (hash: string, repoPath: string) => ({
  commit_state: "committed" as const,
  commit_evidence: { repo_id: "r1", repo_path: repoPath, commit_hash: hash },
});

test("a file proven in one of the task's commits shows only in the commit list", () => {
  const scope = classifyTaskTurnFiles(context([file("src/shared.ts", committed(TASK_HASH, "src/shared.ts"))]), repos);
  assert.deepEqual(scope.uncommitted, []);
  assert.deepEqual(scope.alsoEdited, []);
});

test("a pending file lands in Uncommitted", () => {
  const scope = classifyTaskTurnFiles(context([file("src/wip.ts", { commit_state: "pending" })]), repos);
  assert.deepEqual(scope.uncommitted.map((f) => f.path), ["/repo/src/wip.ts"]);
  assert.deepEqual(scope.alsoEdited, []);
});

test("a file in a foreign commit lands in Also edited with its commit key", () => {
  const scope = classifyTaskTurnFiles(context([file("src/recall.ts", committed(OTHER_HASH, "src/recall.ts"))]), repos);
  assert.deepEqual(scope.alsoEdited.map((item) => [item.reason, item.foreignKey]), [["other_commit", `r1:${OTHER_HASH}`]]);
  assert.deepEqual(scope.foreignKeys, [`r1:${OTHER_HASH}`]);
});

test("unproven files are dropped when a task commit touched the same repo path, kept otherwise", () => {
  const scope = classifyTaskTurnFiles(context([
    file("src/shared.ts", { commit_state: "unknown", commit_evidence: { repo_id: "r1", repo_path: "src/shared.ts" } }),
    file("src/old-shared.ts", { commit_state: "unknown", commit_evidence: { repo_id: "r1", repo_path: "src/old-shared.ts" } }),
    file("src/elsewhere.ts", { commit_state: "unknown", commit_evidence: { repo_id: "r1", repo_path: "src/elsewhere.ts" } }),
    file("legacy.ts"),
  ]), repos);
  assert.deepEqual(scope.alsoEdited.map((item) => [item.file.path, item.reason]), [
    ["/repo/src/elsewhere.ts", "not_in_commit"],
    ["/repo/legacy.ts", "not_in_commit"],
  ]);
});

test("ignored and outside-Git files are Also edited, never Uncommitted", () => {
  const scope = classifyTaskTurnFiles(context([
    file("a.ts", { ignored: true, commit_state: "pending" }),
    file("tmp.ts", { in_repo: false, commit_state: "not_applicable" }),
  ]), repos);
  assert.deepEqual(scope.uncommitted, []);
  assert.deepEqual(scope.alsoEdited.map((item) => item.reason), ["ignored", "outside_repo"]);
});

test("repeated edits of one path keep the newest turn's row", () => {
  const scope = classifyTaskTurnFiles(context([
    file("src/wip.ts", { turn_id: "turn-1", commit_state: "pending", created_at: "2026-10-27T01:00:00Z" }),
    file("src/wip.ts", { turn_id: "turn-2", commit_state: "pending", created_at: "2026-10-27T02:00:00Z" }),
  ]), repos);
  assert.deepEqual(scope.uncommitted.map((f) => f.turn_id), ["turn-2"]);
});
