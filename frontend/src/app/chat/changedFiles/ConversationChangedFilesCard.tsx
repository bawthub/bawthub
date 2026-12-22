"use client";

import { ChevronDown, ExternalLink, FileStack, GitCommitHorizontal, Layers3 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import DiffDocumentModal from "../../diffs/DiffDocumentModal";
import { snapshotDiffEntries, type SnapshotScope } from "./diffDocument";
import { buildReposHref } from "./fileTree";
import ChangedFilesRow from "./ChangedFilesRow";
import { splitCommittableFiles } from "./committable";
import { actionableSummary, collapseSnapshots, summarize } from "./reconciliation";
import { useChangedFileDecisions } from "./useChangedFileDecisions";
import type {
  ChangedFileEntry,
  ChangedFilesSummary,
  CommitChangedFiles,
  ConversationChangedFilesSummary,
} from "./types";

function scopeDescription(summary: ChangedFilesSummary, suffix: string): string {
  const { committable, scratch } = splitCommittableFiles(summary.files);
  const base = `${committable.length} file${committable.length === 1 ? "" : "s"} ${suffix}`;
  if (!scratch.length) return base;
  const scratchNote = `${scratch.length} file${scratch.length === 1 ? "" : "s"} excluded`;
  return committable.length ? `${base} · ${scratchNote}` : scratchNote;
}

function CommitButton({
  label,
  busy,
  disabled,
  onCommit,
}: {
  label: string;
  busy: boolean;
  disabled?: boolean;
  onCommit: () => Promise<void>;
}) {
  return (
    <button
      type="button"
      onClick={() => { void onCommit(); }}
      disabled={busy || disabled}
      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-emerald-300/25 bg-emerald-400/10 px-2 text-caption font-semibold text-emerald-200 transition-[background-color,border-color,color,transform] duration-150 hover:border-emerald-300/45 hover:bg-emerald-400/20 hover:text-emerald-100 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/70 motion-reduce:transition-none"
    >
      <GitCommitHorizontal className="h-3 w-3" />
      {busy ? "Sending…" : label}
    </button>
  );
}

function ScopeSection({
  label,
  description,
  onOpenFile,
  summary,
  action,
  decisions,
}: {
  decisions?: ReturnType<typeof useChangedFileDecisions>;
  label: string;
  description: string;
  summary: ChangedFilesSummary;
  onOpenFile?: (entry: ChangedFileEntry) => void;
  action?: {
    label: string;
    busy: boolean;
    disabled?: boolean;
    onCommit: () => Promise<void>;
  };
}) {
  const [expanded, setExpanded] = useState(true);
  const pending = actionableSummary(summary);
  return (
    <section className="overflow-hidden rounded border border-white/10 bg-slate-950/25">
      <div className="flex min-h-7 items-center gap-1 border-b border-white/10">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          title={description}
          className="flex min-w-0 flex-1 items-center gap-1 self-stretch px-1.5 text-left text-caption transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 motion-reduce:transition-none"
        >
          <ChevronDown aria-hidden="true" className={`h-3 w-3 shrink-0 ${expanded ? "" : "-rotate-90"}`} />
          <span className="truncate font-semibold text-white/80">{label}</span>
          <span className="shrink-0 text-white/45">{summary.total_files}</span>
          <span className="sr-only">{description}</span>
        </button>
        {action && <CommitButton {...action} />}
        <Link to={buildReposHref(summary)} aria-label={`Open ${label.toLowerCase()} diff viewer`}
          title="Open full diff viewer"
          className="flex h-6 w-6 shrink-0 items-center justify-center text-white/50 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70">
          <ExternalLink className="h-3 w-3" />
        </Link>
      </div>
      <ChangedFilesRow
        variant="section"
        scopeLabel={label}
        summary={summary}
        expanded={expanded}
        onExpandedChange={setExpanded}
        onOpenFile={onOpenFile}
        onDecision={decisions?.available ? decisions.change : undefined}
        decisionBusy={decisions?.busy}
      />
      {decisions?.available && pending.total_files > 0 && (
        <div className="flex justify-end border-t border-white/10 px-2">
          <button type="button" disabled={decisions.busy}
            aria-label={`Ignore all ${label.toLowerCase()}`}
            onClick={() => { void decisions.change(pending.files, true); }}
            className="min-h-6 rounded px-1 text-caption text-white/70 hover:bg-white/10 hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-40">
            {decisions.busy ? "Saving…" : "Ignore all"}
          </button>
        </div>
      )}
    </section>
  );
}

/** Explicit, labelled transition from saved snapshots to live Git — never implicit. */
function LiveWorkspaceLink({ summary }: { summary: ChangedFilesSummary }) {
  return (
    <Link
      to={buildReposHref(summary)}
      title="Open the live repository workspace. Current Git state may differ from these saved turn snapshots."
      className="hidden min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-body text-white/70 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 sm:inline-flex"
    >
      <ExternalLink aria-hidden className="h-4 w-4" />
      Live workspace
    </Link>
  );
}

export default function ConversationChangedFilesCard({
  currentTurn,
  aggregate,
  otherTurns,
  loadingAggregate,
  sessionId,
  onCommit,
  onOpenFile,
}: {
  currentTurn: ChangedFilesSummary;
  aggregate: ConversationChangedFilesSummary | null;
  otherTurns: ConversationChangedFilesSummary | null;
  loadingAggregate: boolean;
  sessionId: string | null;
  onCommit: CommitChangedFiles;
  /** Opens a listed file in place instead of in the diff dialog. */
  onOpenFile?: (entry: ChangedFileEntry) => void;
}) {
  const decisions = useChangedFileDecisions(aggregate, sessionId);
  const [showIgnored, setShowIgnored] = useState(false);
  const ignoredFiles = collapseSnapshots(aggregate?.history_files ?? []).filter((file) => file.ignored);
  const visibleCurrent = summarize(currentTurn, currentTurn.files.filter((file) => !file.ignored));
  const [busyScope, setBusyScope] = useState<"turn" | "all" | null>(null);
  const [requestedScopes, setRequestedScopes] = useState<Set<"turn" | "all">>(new Set());
  const commit = async (scope: "turn" | "all", summary: ChangedFilesSummary) => {
    setBusyScope(scope);
    const dismissOnly = !splitCommittableFiles(summary.files).committable.length;
    try {
      await onCommit(summary, sessionId, { dismissOnly });
      setRequestedScopes((current) => {
        const next = new Set(current);
        next.add(scope);
        if (scope === "all") next.add("turn");
        return next;
      });
    } catch {
      // Cancelled preview or failed send — both already surfaced; the scope
      // stays actionable.
    } finally {
      setBusyScope(null);
    }
  };
  const turnActionable = actionableSummary(currentTurn);
  const aggregateSummary = aggregate?.total_files ? aggregate : null;
  const otherHistory = otherTurns?.history_files;
  const otherTurnsSummary = otherTurns && (otherHistory?.length || otherTurns.total_files)
    ? summarize(otherTurns, collapseSnapshots(otherHistory ?? otherTurns.files).filter((file) => !file.ignored)) : null;
  // Opened for one conversation only: a session switch closes it, so a new
  // conversation can never show the previous scope's document or position.
  const sessionKey = sessionId ?? `turn:${currentTurn.turn_id}`;
  const [viewerSessionKey, setViewerSessionKey] = useState<string | null>(null);
  const viewerOpen = viewerSessionKey === sessionKey;
  const documentScopes: SnapshotScope[] = [{ key: "current", label: "Current turn", files: visibleCurrent.files }];
  if (otherTurnsSummary) documentScopes.push({ key: "other", label: "Other files", files: otherTurnsSummary.files });
  if (showIgnored && ignoredFiles.length) documentScopes.push({ key: "ignored", label: "Ignored changes", files: ignoredFiles });
  // The viewer keeps a structurally stable copy, so rebuilding here is cheap.
  const documentEntries = viewerOpen ? snapshotDiffEntries(documentScopes) : [];
  const hasViewableFiles = documentScopes.some((scope) => scope.files.length > 0);
  const aggregateCommittable = aggregateSummary
    ? splitCommittableFiles(aggregateSummary.files).committable.length
    : 0;
  const turnCommittable = splitCommittableFiles(turnActionable.files).committable.length;

  return (
    <div className="self-start flex w-full max-w-full flex-col gap-1 rounded-lg border border-white/10 bg-slate-900/60 p-1">
      <div className="flex min-h-7 items-center gap-1 px-1 text-caption text-white/55">
        <Layers3 className="h-3.5 w-3.5 shrink-0 text-sky-300/75" />
        <div className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-2">
          <div className="font-semibold text-white/75">Conversation changes</div>
          <div className="truncate text-white/45">{aggregate
            ? aggregateSummary ? `${aggregateCommittable} pending or unverified` : "No pending files"
            : "Git verification unavailable"}</div>
        </div>
        {hasViewableFiles && (
          <button
            type="button"
            onClick={() => setViewerSessionKey(sessionKey)}
            aria-haspopup="dialog"
            title="Read every changed file as one scrolling document"
            className="relative inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-sky-300/25 bg-sky-400/10 px-2 text-caption font-semibold text-sky-100 transition-colors before:absolute before:-inset-y-2.5 before:inset-x-0 before:content-[''] hover:border-sky-300/45 hover:bg-sky-400/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 motion-reduce:transition-none"
          >
            <FileStack aria-hidden className="h-3 w-3" />
            View changes
          </button>
        )}
        {aggregateSummary && (
          <CommitButton
            label={requestedScopes.has("all")
              ? (aggregateCommittable ? "Requested" : "Dismissed")
              : (aggregateCommittable ? "Commit all" : "Dismiss")}
            busy={busyScope === "all"}
            disabled={requestedScopes.has("all")}
            onCommit={() => commit("all", aggregateSummary)}
          />
        )}
      </div>
      {decisions.error && <p role="alert" className="px-2 text-caption text-rose-300">{decisions.error}</p>}
      <ScopeSection
        onOpenFile={onOpenFile} decisions={decisions}
        label="Current turn"
        description={scopeDescription(visibleCurrent, "from the latest response")}
        summary={visibleCurrent}
        action={!turnActionable.total_files ? undefined : {
          label: requestedScopes.has("turn")
            ? (turnCommittable ? "Requested" : "Dismissed")
            : (turnCommittable ? (currentTurn.commit_requested ? "Retry commit" : "Commit turn") : "Dismiss"),
          busy: busyScope === "turn",
          disabled: requestedScopes.has("turn"),
          onCommit: () => commit("turn", turnActionable),
        }}
      />
      {otherTurnsSummary && (
        <ScopeSection
          onOpenFile={onOpenFile} decisions={decisions}
          label="Other files"
          description={scopeDescription(otherTurnsSummary, "from other turns")}
          summary={otherTurnsSummary}
        />
      )}
      {!!ignoredFiles.length && <button type="button" aria-expanded={showIgnored}
        onClick={() => setShowIgnored(!showIgnored)}
        className="min-h-6 self-start rounded px-1 text-caption text-white/70 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400">
        {showIgnored ? "Hide" : "Show"} ignored ({ignoredFiles.length})
      </button>}
      {showIgnored && !!ignoredFiles.length && (
        <ScopeSection onOpenFile={onOpenFile} decisions={decisions} label="Ignored changes"
          description="Hidden from commit scope. Restore to include again."
          summary={summarize(currentTurn, ignoredFiles)} />
      )}
      {viewerOpen && (
        <DiffDocumentModal
          entries={documentEntries}
          title="Conversation changes"
          restoreKey={`conversation-changes:${sessionKey}:${showIgnored ? "with-ignored" : "visible"}`}
          subtitle={showIgnored ? <span>incl. ignored</span> : null}
          headerActions={<LiveWorkspaceLink summary={visibleCurrent} />}
          onClose={() => setViewerSessionKey(null)}
        />
      )}
      {loadingAggregate && (
        <div className="px-2 py-1 text-caption text-white/40">Loading conversation aggregate…</div>
      )}
    </div>
  );
}
