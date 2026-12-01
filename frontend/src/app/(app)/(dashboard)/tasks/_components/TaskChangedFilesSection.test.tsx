import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { TaskCommitsResponse } from "@/app/tasks/taskCommits/api";
import type { TaskTurnFileScope } from "@/app/tasks/taskCommits/scope";
import type { TaskChangedFileEntry } from "@/app/tasks/taskContext/api";
import { taskScopeHref, uncommittedSummary } from "@/app/tasks/taskCommits/links";
import { TaskChangedFilesView, groupByDirectory } from "./TaskChangedFilesView";

/*
 * The real container injects `ChangedFilesRow` for the Uncommitted group; it
 * pulls Vite-only icon imports, so these tests use the view's plain fallback.
 */

const EMPTY_SCOPE: TaskTurnFileScope = { uncommitted: [], alsoEdited: [], foreignKeys: [] };
const HASH = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";

function render(node: ReactElement) {
  return renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
}

function turnFile(path: string, overrides: Partial<TaskChangedFileEntry> = {}): TaskChangedFileEntry {
  return {
    turn_id: "turn-1",
    repo_key: "llm-bawt",
    repo_label: "llm-bawt",
    path,
    old_path: null,
    change_kind: "modified",
    additions: 2,
    deletions: 1,
    binary: false,
    truncated: false,
    has_content: true,
    content_type: null,
    ...overrides,
  };
}

const commits: TaskCommitsResponse = {
  task: "TASK-1556",
  errors: [],
  foreign: {},
  repos: [{
    repoId: "r1",
    repoName: "bawthub",
    branch: "main",
    truncated: false,
    commits: [
      { hash: HASH, subject: "TASK-1556 feat: tool results", committedAt: "2026-10-27T01:00:00Z", pushed: false },
      { hash: OTHER, subject: "TASK-1556 fix: shared file", committedAt: "2026-10-26T01:00:00Z", pushed: true },
    ],
    files: [
      {
        path: "src/app/toolResults.ts",
        oldPath: null,
        changeKind: "added",
        includesOtherCommits: false,
        additions: 3,
        deletions: 0,
        commits: [{ hash: HASH, path: "src/app/toolResults.ts", oldPath: null, status: "A", additions: 3, deletions: 0 }],
      },
      {
        path: "src/app/shared.ts",
        oldPath: null,
        changeKind: "modified",
        includesOtherCommits: true,
        additions: 2,
        deletions: 2,
        commits: [
          { hash: OTHER, path: "src/app/shared.ts", oldPath: null, status: "M", additions: 1, deletions: 1 },
          { hash: HASH, path: "src/app/shared.ts", oldPath: null, status: "M", additions: 1, deletions: 1 },
        ],
      },
    ],
  }],
};

test("lists the task's commit files by repo with an open link to the scoped Repos view", () => {
  const html = render(<TaskChangedFilesView taskRef="TASK-1556" commits={commits} scope={EMPTY_SCOPE} isLoading={false} error={null} />);
  assert.match(html, /2 files in 2 commits/);
  assert.match(html, /bawthub/);
  assert.match(html, /toolResults\.ts/);
  assert.match(html, /1 not pushed/);
  assert.match(html, /3 added, 0 removed lines/);
  assert.match(html, /href="\/repos\?scope=task&amp;task=TASK-1556"/);
  assert.equal(taskScopeHref("TASK-9"), "/repos?scope=task&task=TASK-9");
});

test("a file other commits touched in between gets the flag and a per-commit picker", () => {
  const html = render(<TaskChangedFilesView taskRef="TASK-1556" commits={commits} scope={EMPTY_SCOPE} isLoading={false} error={null} />);
  assert.equal((html.match(/includes other commits/g) ?? []).length, 1);
  assert.match(html, /Show only commit fedcba9876543210fedcba9876543210fedcba98/);
  assert.match(html, />01234567</);
});

test("Uncommitted and Also edited are separate groups; Also edited starts collapsed", () => {
  const scope: TaskTurnFileScope = {
    uncommitted: [turnFile("src/wip.ts")],
    alsoEdited: [{ file: turnFile("src/recall.ts"), reason: "other_commit", foreignKey: `r1:${OTHER}` }],
    foreignKeys: [`r1:${OTHER}`],
  };
  const html = render(<TaskChangedFilesView taskRef="TASK-1556" commits={commits} scope={scope} isLoading={false} error={null} />);
  assert.match(html, /Uncommitted/);
  assert.match(html, /src\/wip\.ts/);
  assert.match(html, /Also edited in these turns/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /recall\.ts/, "collapsed rows are not rendered");
});

test("empty, loading and error states", () => {
  const empty = render(<TaskChangedFilesView taskRef="TASK-7" commits={{ ...commits, repos: [] }} scope={EMPTY_SCOPE} isLoading={false} error={null} />);
  assert.match(empty, /No commits for TASK-7 yet/);
  assert.doesNotMatch(empty, /Open TASK-7 changes in Repos/);
  assert.match(render(<TaskChangedFilesView taskRef="TASK-7" commits={undefined} scope={EMPTY_SCOPE} isLoading error={null} />), /Loading/);
  const failed = render(<TaskChangedFilesView taskRef="TASK-7" commits={undefined} scope={EMPTY_SCOPE} isLoading={false} error={new Error("500")} />);
  assert.match(failed, /Failed to load changed files: 500/);
  assert.doesNotMatch(failed, /No commits/);
  assert.doesNotMatch(failed, /Retry/, "no Retry without a handler");
});

test("failed and partial loads offer Retry (TASK-1616 F5)", () => {
  const noop = () => {};
  const failed = render(<TaskChangedFilesView taskRef="TASK-7" commits={undefined} scope={EMPTY_SCOPE} isLoading={false} error={new Error("500")} onRetry={noop} />);
  assert.match(failed, /role="alert"/);
  assert.match(failed, /aria-label="Retry loading changed files"/);
  const partial = render(
    <TaskChangedFilesView
      taskRef="TASK-7" commits={commits} scope={EMPTY_SCOPE} isLoading={false} error={null} onRetry={noop}
      failures={[{ kind: "changed_files", message: "The operation was aborted due to timeout", affectedTurns: 2 }]}
    />,
  );
  assert.match(partial, /Turn edits didn&#x27;t load \(2 turns\): The operation was aborted due to timeout/);
  assert.match(partial, /aria-label="Retry loading changed files"/);
  const running = render(<TaskChangedFilesView taskRef="TASK-7" commits={undefined} scope={EMPTY_SCOPE} isLoading={false} error={new Error("500")} onRetry={noop} retrying />);
  assert.match(running, /Retrying…/);
});

test("uncommittedSummary totals the loose files and lists their turns", () => {
  const summary = uncommittedSummary([turnFile("a.ts"), turnFile("b.ts", { turn_id: "turn-2" })]);
  assert.deepEqual(summary && [summary.total_files, summary.total_additions, summary.total_deletions, summary.turn_ids], [2, 4, 2, ["turn-1", "turn-2"]]);
  assert.equal(uncommittedSummary([]), null);
});

test("files group under one directory header; a lone file keeps its own row (TASK-1682)", () => {
  const file = (path: string) => ({
    path, oldPath: null, changeKind: "modified" as const, includesOtherCommits: false, additions: 1, deletions: 0,
    commits: [{ hash: HASH, path, oldPath: null, status: "M" as const, additions: 1, deletions: 0 }],
  });
  const repo = commits.repos[0];
  const many: TaskCommitsResponse = {
    ...commits,
    repos: [{ ...repo, files: [
      file("frontend/src/app/chat/toolResults/b.tsx"),
      file("README.md"),
      file("frontend/src/app/chat/toolResults/a.tsx"),
      file("frontend/server/index.ts"),
    ] }],
  };
  const html = render(<TaskChangedFilesView taskRef="TASK-1682" commits={many} scope={EMPTY_SCOPE} isLoading={false} error={null} />);
  // The shared directory appears once as a header (its title + text), not once per file.
  assert.equal((html.match(/<bdi dir="ltr">frontend\/src\/app\/chat\/toolResults\/<\/bdi>/g) ?? []).length, 1);
  assert.match(html, /aria-label="frontend\/src\/app\/chat\/toolResults\/"/);
  // Grouped rows show only the name; the lone file keeps its directory inline.
  assert.match(html, /<bdi dir="ltr">frontend\/server\/<\/bdi>/);
  assert.ok(html.indexOf(">a.tsx<") < html.indexOf(">b.tsx<"), "names sort within a directory");
  assert.match(html, /min-h-7 pointer-coarse:min-h-11/, "dense rows keep a 44px touch target");
  assert.doesNotMatch(html, /class="flex min-h-11 w-full/, "no fixed 44px rows with a mouse");
  assert.match(html, /Open diff for frontend\/src\/app\/chat\/toolResults\/a\.tsx/, "row click target is unchanged");
});

test("groupByDirectory orders directories and names by path", () => {
  const groups = groupByDirectory(["b/z.ts", "a.ts", "b/y.ts", "c/x.ts"], (p) => p);
  assert.deepEqual(groups.map((g) => [g.directory, g.items]), [["", ["a.ts"]], ["b/", ["b/y.ts", "b/z.ts"]], ["c/", ["c/x.ts"]]]);
});
