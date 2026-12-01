"use client";

/**
 * Pure view of the task popup's "Changed files" section (TASK-704, TASK-1599).
 *
 * The main list is the task's own TASK-N commits, grouped by repo. Linked-turn
 * edits that aren't committed yet sit in "Uncommitted"; edits that landed under
 * another commit (or none) sit in a collapsed "Also edited in these turns".
 *
 * Isolated from the container so tests can render it under a bare
 * `node --import tsx --test` runner: the container injects `ChangedFilesRow`
 * (Vite-only icon imports) and owns the diff modal.
 */

import { ChevronDown, Loader2, Maximize2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { TaskTag } from "@/app/tasks/TaskTag";
import { splitDiffPath } from "@/app/diffs/document";
import type { TaskChangedFilesSummary, TaskContextFailure } from "@/app/tasks/taskContext/api";
import type { ForeignCommit, TaskCommitFile, TaskCommitsRepo, TaskCommitsResponse } from "@/app/tasks/taskCommits/api";
import type { AlsoEditedFile, TaskTurnFileScope } from "@/app/tasks/taskCommits/scope";
import { shortHash } from "@/app/tasks/taskCommits/entries";
import { taskScopeHref, uncommittedSummary } from "@/app/tasks/taskCommits/links";
import { displayPathForChangedFile } from "@/app/chat/changedFiles/fileTree";
import RetryButton from "./RetryButton";

const SECTION_LABEL = "text-caption font-semibold uppercase tracking-[0.14em] text-white/55";
const SUBHEAD = "text-caption font-semibold uppercase tracking-[0.12em] text-white/45";

const KIND: Record<TaskCommitFile["changeKind"], { letter: string; tone: string; label: string }> = {
  added: { letter: "A", tone: "text-emerald-300", label: "Added" },
  modified: { letter: "M", tone: "text-sky-300", label: "Modified" },
  deleted: { letter: "D", tone: "text-rose-300", label: "Deleted" },
  renamed: { letter: "R", tone: "text-amber-200", label: "Renamed" },
};

export type UncommittedRenderer = (summary: TaskChangedFilesSummary) => ReactNode;

/** Dense row: 28px with a mouse, the app's 44px touch target on coarse pointers. */
const ROW = "min-h-7 pointer-coarse:min-h-11";

/**
 * A directory shown start-truncated, so its deepest (most specific) folders
 * stay visible: `…/chat/toolResults/`.
 */
function DirectoryText({ directory, className = "" }: { directory: string; className?: string }) {
  return (
    <span dir="rtl" className={`min-w-0 truncate text-left text-white/40 ${className}`}>
      <bdi dir="ltr">{directory}</bdi>
    </span>
  );
}

function PathLabel({ path, oldPath, showDirectory = true }: { path: string; oldPath?: string | null; showDirectory?: boolean }) {
  const { directory, basename } = splitDiffPath(path);
  return (
    // The directory gives way first so the file name stays readable on narrow screens.
    <span className="flex min-w-0 flex-1 items-baseline font-mono text-caption" title={oldPath ? `${oldPath} → ${path}` : path}>
      {showDirectory && directory && <DirectoryText directory={directory} />}
      <span className="min-w-0 max-w-full shrink-0 truncate text-white/85">{basename}</span>
    </span>
  );
}

export interface DirectoryGroup<T> {
  directory: string;
  items: T[];
}

/**
 * Groups items by their path's directory, directories and names in path order.
 * One header per directory replaces the prefix that used to repeat on every row.
 */
export function groupByDirectory<T>(items: readonly T[], pathOf: (item: T) => string): DirectoryGroup<T>[] {
  const groups = new Map<string, T[]>();
  const sorted = [...items].sort((a, b) => {
    const pa = splitDiffPath(pathOf(a));
    const pb = splitDiffPath(pathOf(b));
    return pa.directory.localeCompare(pb.directory) || pa.basename.localeCompare(pb.basename);
  });
  for (const item of sorted) {
    const { directory } = splitDiffPath(pathOf(item));
    const group = groups.get(directory);
    if (group) group.push(item);
    else groups.set(directory, [item]);
  }
  return [...groups].map(([directory, grouped]) => ({ directory, items: grouped }));
}

function CommitFileRow({ repo, file, onOpen, grouped = false }: {
  repo: TaskCommitsRepo;
  file: TaskCommitFile;
  onOpen?: (repo: TaskCommitsRepo, file: TaskCommitFile, commit: string | null) => void;
  /** Under a directory header: indent and show the name only. */
  grouped?: boolean;
}) {
  const kind = KIND[file.changeKind];
  return (
    <li className="rounded-md transition-colors hover:bg-white/[0.04] motion-reduce:transition-none">
      <button
        type="button"
        onClick={() => onOpen?.(repo, file, null)}
        className={`flex ${ROW} w-full min-w-0 items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 ${grouped ? "pl-5 pr-2" : "px-2"}`}
        aria-label={`Open diff for ${file.path}`}
      >
        <span className={`w-3 shrink-0 font-mono text-caption font-semibold ${kind.tone}`} title={kind.label}>{kind.letter}</span>
        <PathLabel path={file.path} oldPath={file.oldPath} showDirectory={!grouped} />
        {file.includesOtherCommits && (
          <span
            className="shrink-0 rounded-full border border-amber-300/25 bg-amber-500/[0.08] px-1.5 py-[1px] text-caption text-amber-200/85"
            title="Another commit changed this file between this task's commits; pick a commit to see only the task's change"
          >
            includes other commits
          </span>
        )}
        {file.additions != null && file.deletions != null && (
          <span className="shrink-0 font-mono text-caption tabular-nums" aria-label={`${file.additions} added, ${file.deletions} removed lines`}>
            <span className="text-emerald-300/80">+{file.additions}</span>{" "}
            <span className="text-rose-300/80">−{file.deletions}</span>
          </span>
        )}
      </button>
      {file.includesOtherCommits && (
        <div className={`flex flex-wrap items-center gap-2 pb-1.5 pr-2 ${grouped ? "pl-10" : "pl-7"}`} aria-label={`Commits for ${file.path}`}>
          {file.commits.map((change) => (
            <button
              key={change.hash}
              type="button"
              onClick={() => onOpen?.(repo, file, change.hash)}
              className="touch-hit rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-caption text-sky-200/80 hover:bg-white/[0.08] hover:text-sky-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
              title={`Show only commit ${change.hash}`}
            >
              {shortHash(change.hash)}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

function RepoCommits({ repo, onOpen }: {
  repo: TaskCommitsRepo;
  onOpen?: (repo: TaskCommitsRepo, file: TaskCommitFile, commit: string | null) => void;
}) {
  const unpushed = repo.commits.filter((commit) => !commit.pushed).length;
  return (
    <section aria-label={`${repo.repoName} commits`} className="rounded-xl border border-white/8 bg-white/[0.02] p-1.5">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 pb-1 pt-0.5 text-caption">
        <span className="font-medium text-white/85">{repo.repoName}</span>
        <span className="font-mono text-caption text-white/40">{repo.branch}</span>
        <span className="text-caption text-white/45">
          {repo.commits.length} commit{repo.commits.length === 1 ? "" : "s"} · {repo.files.length} file{repo.files.length === 1 ? "" : "s"}
        </span>
        {unpushed > 0 && (
          <span className="rounded-full border border-amber-300/25 bg-amber-500/[0.08] px-1.5 py-[1px] text-caption text-amber-200/85">
            {unpushed} not pushed
          </span>
        )}
      </header>
      <ul className="mb-1 px-2">
        {repo.commits.map((commit) => (
          <li key={commit.hash} className="flex min-w-0 items-baseline gap-2 text-caption">
            <span className="shrink-0 font-mono text-caption text-white/45" title={commit.hash}>{shortHash(commit.hash)}</span>
            <span className="min-w-0 truncate text-white/65" title={commit.subject}>{commit.subject}</span>
          </li>
        ))}
      </ul>
      <ul className="max-w-[48rem]" aria-label={`${repo.repoName} files`}>
        {groupByDirectory(repo.files, (file) => file.path).map(({ directory, items }) =>
          items.length === 1 || !directory ? (
            items.map((file) => <CommitFileRow key={file.path} repo={repo} file={file} onOpen={onOpen} />)
          ) : (
            <li key={directory}>
              <div className={`flex ${ROW} items-center px-2 font-mono text-caption`} title={directory}>
                <DirectoryText directory={directory} />
              </div>
              <ul aria-label={directory}>
                {items.map((file) => <CommitFileRow key={file.path} repo={repo} file={file} onOpen={onOpen} grouped />)}
              </ul>
            </li>
          ),
        )}
      </ul>
      {repo.truncated && (
        <p className="px-2 pt-1 text-caption text-amber-300/75">Only the newest commits are listed.</p>
      )}
    </section>
  );
}

const REASON: Record<Exclude<AlsoEditedFile["reason"], "other_commit">, string> = {
  not_in_commit: "not found in a commit",
  outside_repo: "outside a repo",
  ignored: "ignored",
};

function AlsoEditedRow({ item, foreign, onOpen }: {
  item: AlsoEditedFile;
  foreign: Record<string, ForeignCommit> | undefined;
  onOpen?: (item: AlsoEditedFile) => void;
}) {
  const resolved = item.foreignKey ? foreign?.[item.foreignKey] : undefined;
  const hash = item.file.commit_evidence?.commit_hash;
  const repoLabel = item.file.repo_label?.trim() || item.file.repo_key;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen?.(item)}
        disabled={!item.file.has_content}
        className={`flex ${ROW} w-full min-w-0 items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:cursor-default disabled:hover:bg-transparent motion-reduce:transition-none`}
        aria-label={`Open saved turn diff for ${item.file.path}`}
      >
        {resolved?.taskRef ? (
          <TaskTag shortId={resolved.taskRef} />
        ) : item.reason === "other_commit" && hash ? (
          <span className="shrink-0 font-mono text-caption text-white/45" title={resolved?.subject ?? hash}>{shortHash(hash)}</span>
        ) : null}
        <PathLabel path={`${repoLabel}/${displayPathForChangedFile(item.file)}`} />
        {item.reason !== "other_commit" && (
          <span className="shrink-0 text-caption italic text-white/40">{REASON[item.reason]}</span>
        )}
      </button>
    </li>
  );
}

export interface TaskChangedFilesViewProps {
  taskRef: string;
  commits: TaskCommitsResponse | undefined;
  scope: TaskTurnFileScope;
  foreign?: Record<string, ForeignCommit>;
  isLoading: boolean;
  error: Error | null;
  failures?: readonly TaskContextFailure[];
  onOpenCommit?: (repo: TaskCommitsRepo, file: TaskCommitFile, commit: string | null) => void;
  onOpenAlsoEdited?: (item: AlsoEditedFile) => void;
  /** Container supplies `ChangedFilesRow`; tests may stub it. */
  renderUncommitted?: UncommittedRenderer;
  /** TASK-1616 F5: re-fetch after a failed or partial load. Omit to hide Retry. */
  onRetry?: () => void;
  retrying?: boolean;
}

export function TaskChangedFilesView({
  taskRef,
  commits,
  scope,
  foreign,
  isLoading,
  error,
  failures = [],
  onOpenCommit,
  onOpenAlsoEdited,
  renderUncommitted,
  onRetry,
  retrying = false,
}: TaskChangedFilesViewProps) {
  const [alsoOpen, setAlsoOpen] = useState(false);
  const repos = commits?.repos ?? [];
  const fileCount = repos.reduce((sum, repo) => sum + repo.files.length, 0);
  const commitCount = repos.reduce((sum, repo) => sum + repo.commits.length, 0);
  const uncommitted = uncommittedSummary(scope.uncommitted);
  const empty = !isLoading && !error && fileCount === 0 && !uncommitted && scope.alsoEdited.length === 0;

  return (
    <section aria-labelledby="task-changed-files-heading">
      <div className="mb-2 flex min-h-7 items-center gap-2">
        <span id="task-changed-files-heading" className={SECTION_LABEL}>Changed files</span>
        {commitCount > 0 && (
          <span className="text-caption text-white/50">
            {fileCount} file{fileCount === 1 ? "" : "s"} in {commitCount} commit{commitCount === 1 ? "" : "s"}
          </span>
        )}
        {isLoading && (
          <span className="inline-flex items-center gap-1 text-caption text-white/50">
            <Loader2 className="h-3 w-3 animate-spin" /> Loading
          </span>
        )}
        {(fileCount > 0 || uncommitted) && (
          <Link
            to={taskScopeHref(taskRef)}
            className="touch-hit ml-auto flex h-8 w-8 items-center justify-center rounded-md text-white/55 hover:bg-white/[0.06] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
            title="Open in Repos"
            aria-label={`Open ${taskRef} changes in Repos`}
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>

      {error && !isLoading && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl border border-red-400/20 bg-red-500/10 py-1 pl-3.5 pr-1 text-caption text-red-200">
          <span className="min-w-0 py-2 [overflow-wrap:anywhere]">Failed to load changed files: {error.message}</span>
          {onRetry && <RetryButton onRetry={onRetry} retrying={retrying} label="Retry loading changed files" />}
        </div>
      )}
      {empty && (
        <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-3 py-4 text-center text-caption italic text-white/35">
          No commits for {taskRef} yet
        </div>
      )}

      <div className="space-y-2">
        {repos.map((repo) => <RepoCommits key={repo.repoId} repo={repo} onOpen={onOpenCommit} />)}

        {uncommitted && (
          <section aria-label="Uncommitted" className="rounded-xl border border-white/8 bg-white/[0.02] p-1.5">
            <p className={`${SUBHEAD} px-2 pb-1 pt-0.5`}>Uncommitted</p>
            {renderUncommitted?.(uncommitted) ?? (
              <ul>{uncommitted.files.map((file) => <li key={`${file.turn_id}:${file.path}`} className="px-2 font-mono text-caption text-white/70">{file.path}</li>)}</ul>
            )}
          </section>
        )}

        {scope.alsoEdited.length > 0 && (
          <section aria-label="Also edited in these turns" className="rounded-xl border border-white/8 p-1.5">
            <button
              type="button"
              onClick={() => setAlsoOpen((open) => !open)}
              aria-expanded={alsoOpen}
              className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 text-left hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
            >
              <ChevronDown className={`h-3.5 w-3.5 text-white/50 transition-transform motion-reduce:transition-none ${alsoOpen ? "" : "-rotate-90"}`} />
              <span className={SUBHEAD}>Also edited in these turns</span>
              <span className="text-caption text-white/40">{scope.alsoEdited.length}</span>
            </button>
            {alsoOpen && (
              <ul className="max-w-[48rem] pt-0.5">
                {scope.alsoEdited.map((item) => (
                  <AlsoEditedRow key={`${item.file.turn_id}:${item.file.repo_key}:${item.file.path}`} item={item} foreign={foreign} onOpen={onOpenAlsoEdited} />
                ))}
              </ul>
            )}
          </section>
        )}
      </div>

      {!isLoading && ((commits?.errors.length ?? 0) > 0 || failures.length > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 text-caption text-amber-300/80">
          <span className="min-w-0 py-1 [overflow-wrap:anywhere]">
            {[
              ...(commits?.errors ?? []).map((item) => `${item.repoName}: ${item.message}`),
              ...failures.map((f) => `Turn edits didn't load (${f.affectedTurns} turn${f.affectedTurns === 1 ? "" : "s"}): ${f.message}`),
            ].join(" · ")}
          </span>
          {onRetry && <RetryButton onRetry={onRetry} retrying={retrying} label="Retry loading changed files" />}
        </div>
      )}
    </section>
  );
}
