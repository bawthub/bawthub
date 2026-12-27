"use client";

/**
 * TASK-1599: Repos view scoped to one task's commits or to specific turns
 * (`/repos?scope=task&task=TASK-N`, `/repos?scope=turn&turn=<id>`). Unlike the
 * live-worktree lenses, this reads history: task commits from Git, turn edits
 * from their saved snapshots. Rendered with the shared continuous diff viewer.
 */

import { useMemo, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Link } from "react-router-dom";
import { useQueries } from "@tanstack/react-query";
import PageShell from "@/app/_components/PageShell";
import ContinuousDiffViewer from "@/app/diffs/ContinuousDiffViewer";
import type { DiffDocumentEntry } from "@/app/diffs/document";
import { snapshotDiffEntries } from "@/app/chat/changedFiles/diffDocument";
import type { ChangedFilesSummary } from "@/app/chat/changedFiles/types";
import { TaskTag } from "@/app/tasks/TaskTag";
import { useTaskConversationContext } from "@/app/tasks/taskContext/useTaskConversationContext";
import { parseTaskRef, useTaskCommits } from "@/app/tasks/taskCommits/api";
import { classifyTaskTurnFiles } from "@/app/tasks/taskCommits/scope";
import { commitDiffEntries } from "@/app/tasks/taskCommits/entries";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { Notice } from "@/lib/ui/Notice";
import RetryButton from "../../tasks/_components/RetryButton";

export const MAX_SCOPED_TURNS = 50;

const PANE = "overflow-hidden rounded-xl border border-sky-200/[0.12] shadow-[0_6px_18px_rgba(2,6,23,0.18)]";

function ScopeFrame({ heading, entries, title, loading, error, notice = null, empty, onRetry, retrying = false }: {
  heading: ReactNode;
  entries: DiffDocumentEntry[];
  title: string;
  loading: boolean;
  error: Error | null;
  /** A partial failure: the rest of the scope still renders below it. */
  notice?: string | null;
  empty: string;
  /** Reads what failed again; left out when trying again can't help. */
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const retry = onRetry && <RetryButton onRetry={onRetry} retrying={retrying} />;
  return (
    <PageShell className="min-w-0 pt-0" noScrollButton>
      <header className="flex h-10 min-w-0 items-center gap-2 border-b border-white/[0.07] px-1">
        <Link
          to="/repos"
          className="flex h-8 shrink-0 items-center gap-1 rounded-md px-1.5 text-caption font-semibold text-white/90 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
          aria-label="Back to the live Repos workspace"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Repos
        </Link>
        <span className="flex min-w-0 items-center gap-2 border-l border-white/[0.07] pl-2 text-caption text-white/70">{heading}</span>
      </header>
      {notice && !error && !loading && (
        <Notice tone="warning" size="sm" live className="mx-1.5 mt-1.5" action={retry}>{notice}</Notice>
      )}
      {error ? (
        <Notice tone="error" className="m-3" action={retry}>{error.message}</Notice>
      ) : loading ? (
        <div className="flex min-h-[22rem] items-center justify-center text-body text-white/40">Loading changes…</div>
      ) : (
        <div className="flex h-[calc(100dvh-var(--app-nav-height,56px)-2.75rem-var(--app-secondary-nav-height,0px)-var(--ops-strip-offset,0px)-var(--event-row-offset,0px))] min-h-[22rem] min-w-0 p-1.5">
          <main className={`min-h-0 min-w-0 flex-1 ${PANE}`} aria-label="File diffs">
            <ContinuousDiffViewer
              entries={entries}
              title={title}
              restoreKey={`repos-scope:${title}`}
              emptyState={<div className="px-4 py-12 text-center text-body text-white/50">{empty}</div>}
            />
          </main>
        </div>
      )}
    </PageShell>
  );
}

function TaskScope({ taskRef }: { taskRef: string }) {
  const commits = useTaskCommits(taskRef);
  const context = useTaskConversationContext(taskRef);
  const entries = useMemo(() => {
    const repos = commits.data?.repos ?? [];
    const { uncommitted } = classifyTaskTurnFiles(context.data, repos);
    const loose = snapshotDiffEntries([{ key: "uncommitted", label: "Uncommitted", files: uncommitted }])
      .map((entry) => ({ ...entry, groupKey: `uncommitted\u0000${entry.groupKey}`, groupLabel: `Uncommitted · ${entry.groupLabel}` }));
    return [...commitDiffEntries(taskRef, repos), ...loose];
  }, [commits.data, context.data, taskRef]);
  return (
    <ScopeFrame
      heading={<><TaskTag shortId={taskRef} /><span>commits</span></>}
      entries={entries}
      title={`${taskRef} changes`}
      loading={commits.isPending || context.isPending}
      error={(commits.error ?? null) as Error | null}
      notice={context.error ? `Uncommitted changes didn't load: ${(context.error as Error).message}` : null}
      empty={`No commits for ${taskRef} yet`}
      onRetry={() => { for (const read of [commits, context]) if (read.error) void read.refetch(); }}
      retrying={commits.isFetching || context.isFetching}
    />
  );
}

async function fetchTurnSummary(turnId: string, signal: AbortSignal): Promise<ChangedFilesSummary | null> {
  const response = await fetch(
    `/api/chat/proxy/v1/turn-changed-files?${new URLSearchParams({ turn_id: turnId })}`,
    failureShownByCaller({ cache: "no-store", signal }),
  );
  if (!response.ok) throw new Error(`Turn changes failed to load (${response.status})`);
  const payload = await response.json() as { turn?: ChangedFilesSummary | null };
  return payload.turn ?? null;
}

// Module-level so TanStack keeps the combined result stable between renders.
function combineTurns(results: Array<{ data?: ChangedFilesSummary | null; isPending: boolean; isFetching: boolean; error: Error | null; refetch: () => unknown }>) {
  return {
    fetching: results.some((result) => result.isFetching),
    failed: results.filter((result) => result.error).map((result) => result.refetch),
    files: results.flatMap((result) => result.data?.files ?? []),
    loading: results.some((result) => result.isPending),
    error: results.find((result) => result.error)?.error ?? null,
  };
}

function TurnScope({ turnIds }: { turnIds: string[] }) {
  const turns = useQueries({
    queries: turnIds.map((turnId) => ({
      queryKey: ["turn-changed-files-summary", turnId],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchTurnSummary(turnId, signal),
      staleTime: 60_000,
    })),
    combine: combineTurns,
  });
  const entries = useMemo(
    () => snapshotDiffEntries([{ key: "turns", label: "Turns", files: turns.files }]),
    [turns.files],
  );
  return (
    <ScopeFrame
      heading={<span>{turnIds.length} turn{turnIds.length === 1 ? "" : "s"}</span>}
      entries={entries}
      title={turnIds.length === 1 ? "Turn changes" : `Changes in ${turnIds.length} turns`}
      loading={turns.loading}
      error={turns.error}
      empty="No saved file changes for these turns"
      onRetry={() => { for (const refetch of turns.failed) refetch(); }}
      retrying={turns.fetching}
    />
  );
}

/** Mounted by the Repos page when `scope` is present in the URL. */
export default function ScopedChangesPage({ params }: { params: URLSearchParams }) {
  const scope = params.get("scope");
  if (scope === "task") {
    const taskRef = parseTaskRef(params.get("task"));
    if (taskRef) return <TaskScope taskRef={taskRef} />;
  }
  if (scope === "turn") {
    const turnIds = [...new Set(params.getAll("turn").filter(Boolean))].slice(0, MAX_SCOPED_TURNS);
    if (turnIds.length) return <TurnScope turnIds={turnIds} />;
  }
  return (
    <ScopeFrame
      heading={<span>Unknown scope</span>}
      entries={[]}
      title="Scoped changes"
      loading={false}
      error={new Error("This link needs scope=task&task=TASK-N or scope=turn&turn=<id>.")}
      empty=""
    />
  );
}
