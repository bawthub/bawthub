import assert from "node:assert/strict";
import test from "node:test";

import type { TrackedRepoWithSummary } from "./api";
import { filesRedirectTarget, repoPickerDetail, repoPickerLabel } from "./reposPages";

const repos = [
  { id: "p1", name: "proj", path: "proj", createdAt: "2026-01-01T00:00:00Z", kind: "repo", summary: { branch: "main", changed: 0 } },
  {
    id: "wt-p1-0123456789abcdef", name: "proj · al", path: ".wt-proj-al", createdAt: "2026-01-01T00:00:00Z",
    kind: "worktree", parentId: "p1", owner: "al", task: "TASK-9",
    summary: { branch: "al/TASK-9-thing", changed: 2, ahead: 3, upstream: "origin/main" },
  },
] as unknown as TrackedRepoWithSummary[];

test("old ?mode=files links open the Files page, keeping the rest of the query and hash", () => {
  assert.equal(filesRedirectTarget("?mode=files", ""), "/repos/files");
  assert.equal(filesRedirectTarget("?repo=p1&mode=files&x=1", "#top"), "/repos/files?repo=p1&x=1#top");
});

test("repo picker labels a tracked repo by name and changed count", () => {
  assert.equal(repoPickerLabel(repos[0]), "proj · 0");
});

test("repo picker labels a worktree by owner, task, branch, commits ahead and changes", () => {
  assert.equal(repoPickerLabel(repos[1]), "↳ al TASK-9 al/TASK-9-thing ↑3 · 2");
});

test("an unowned worktree shows its path without inventing owner or task", () => {
  const unowned = { ...repos[1], owner: null, task: null, path: ".wt-proj-al-TASK-10", summary: { branch: "byte/TASK-11-mismatch", changed: 0 } } as unknown as TrackedRepoWithSummary;
  assert.equal(repoPickerLabel(unowned), "↳ .wt-proj-al-TASK-10 byte/TASK-11-mismatch · 0");
});

test("the open picker's detail line spells out the full path and all metadata", () => {
  assert.equal(repoPickerDetail(repos[0]), "proj · main · 0 changed");
  assert.equal(repoPickerDetail(repos[1]), ".wt-proj-al · al · TASK-9 · al/TASK-9-thing · 3 ahead · 2 changed");
  const prefix = "/srv/example/.worktrees/.wt-project-with-a-long-shared-prefix";
  const one = { ...repos[1], owner: null, task: null, path: `${prefix}-one` } as unknown as TrackedRepoWithSummary;
  const two = { ...repos[1], owner: null, task: null, path: `${prefix}-two` } as unknown as TrackedRepoWithSummary;
  assert.ok(repoPickerDetail(one).startsWith(`${prefix}-one · `));
  assert.notEqual(repoPickerDetail(one), repoPickerDetail(two));
});
