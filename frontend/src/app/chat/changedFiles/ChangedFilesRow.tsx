"use client";

/** Compact per-turn changed-file list grouped by repository. */
import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Check, ChevronDown, CircleHelp, Clock3, ExternalLink, EyeOff, FolderGit2, GitCommitHorizontal, RotateCcw, Terminal, Scissors } from "lucide-react";
import FileTypeIcon from "@/app/_components/FileTypeIcon";
import PathTreeView from "@/app/diffs/PathTreeView";
import DiffDocumentModal from "../../diffs/DiffDocumentModal";
import { snapshotDiffEntries, snapshotEntryId } from "./diffDocument";
import { buildChangedFileGroups, buildReposHref, displayPathForChangedFile, workspaceTag } from "./fileTree";
import { actionableSummary, verifiedCommitLabel } from "./reconciliation";
import type { ChangedFileEntry, ChangedFilesSummary, CommitChangedFiles } from "./types";
import { useFoldPanel } from "../useFoldPanel";

const KIND_META: Record<string, { label: string; badge: string; cls: string }> = {
  added: { label: "Added", badge: "A", cls: "text-emerald-300 bg-emerald-400/10" },
  modified: { label: "Modified", badge: "M", cls: "text-amber-300 bg-amber-400/10" },
  deleted: { label: "Deleted", badge: "D", cls: "text-rose-300 bg-rose-400/10" },
  renamed: { label: "Renamed", badge: "R", cls: "text-sky-300 bg-sky-400/10" },
};

function kindMeta(kind: string) {
  return KIND_META[kind] ?? { label: kind, badge: "•", cls: "text-white/60 bg-white/10" };
}

function entryKey(entry: ChangedFileEntry): string {
  return `${entry.turn_id}::${entry.repo_key}::${entry.repo_label ?? ""}::${entry.workspace_id ?? ""}::${entry.path}`;
}

function RepositorySummary({ label, files }: {
  label: string;
  files: ChangedFileEntry[];
}) {
  const additions = files.reduce((total, file) => total + (file.additions ?? 0), 0);
  const deletions = files.reduce((total, file) => total + (file.deletions ?? 0), 0);
  return (
    <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
      <span className="max-w-48 truncate font-semibold text-white/85">{label}</span>
      <span className="text-white/35">·</span>
      <span className="text-white/65">{files.length} file{files.length === 1 ? "" : "s"}</span>
      <span className="flex gap-1 tabular-nums">
        {additions > 0 && <span className="text-emerald-300">+{additions}</span>}
        {deletions > 0 && <span className="text-rose-300">−{deletions}</span>}
      </span>
    </span>
  );
}

function splitPath(path: string): { directory: string; filename: string } {
  const separator = path.lastIndexOf("/");
  return separator < 0
    ? { directory: "", filename: path }
    : { directory: path.slice(0, separator + 1), filename: path.slice(separator + 1) };
}

/**
 * TASK-914: opening one file lands on it inside the continuous document for the
 * originating scope (this row's files), so the reader can keep scrolling.
 */
function OpenScopeDocument({ files, scopeLabel, initialId, onClose }: {
  files: ChangedFileEntry[];
  scopeLabel: string;
  initialId: string;
  onClose: () => void;
}) {
  const entries = useMemo(
    () => snapshotDiffEntries([{ key: "scope", label: scopeLabel, files }]),
    [files, scopeLabel],
  );
  return (
    <DiffDocumentModal
      entries={entries}
      title={scopeLabel}
      initialId={initialId}
      onClose={onClose}
    />
  );
}

function FileRow({ entry, onOpen }: {
  entry: ChangedFileEntry;
  onOpen: (entry: ChangedFileEntry) => void;
}) {
  const meta = kindMeta(entry.change_kind);
  const path = displayPathForChangedFile(entry);
  const repoLabel = entry.repo_label?.trim();
  const qualifiedPath = repoLabel ? `${repoLabel}/${path}` : path;
  const { filename } = splitPath(path);
  const stateLabel = entry.ignored ? "Ignored" : entry.commit_state === "committed"
    ? `Committed${entry.commit_evidence?.commit_hash ? ` as ${entry.commit_evidence.commit_hash}` : ""} (push not verified)`
    : entry.commit_state === "cleared" ? "Workspace removed"
    : `${entry.commit_requested ? "Requested · " : ""}${entry.commit_state === "pending" ? "Pending" : "Unverified"}`;
  const StateIcon = entry.ignored ? EyeOff : entry.commit_state === "committed" ? Check
    : entry.commit_requested ? GitCommitHorizontal : entry.commit_state === "pending" ? Clock3 : CircleHelp;
  const content = (
    <>
      <FileTypeIcon path={path} className="h-[15px] w-[15px] shrink-0" />
      <span className="@container/path flex min-w-0 flex-1 items-center overflow-hidden text-left font-[family-name:'SF_Mono','Fira_Code','Consolas',monospace] text-caption leading-4"
        title={[qualifiedPath, workspaceTag(entry), entry.provenance === "command_observation" && "via command", entry.binary && "binary", entry.truncated && "truncated"].filter(Boolean).join(" — ")}>
        <span className="flex min-w-0 flex-1 items-baseline" data-changed-file-path>
          <span className="min-w-0 flex-1 truncate font-semibold text-white/90" data-changed-file-name>{filename}</span>
        </span>
        {/* Path width, not viewport width: split panes and compact docks can
            be narrow on desktop too. Metadata yields to the filename first. */}
        <span className="hidden max-w-[45%] shrink-0 items-center gap-1 overflow-hidden pl-1.5 @min-[14rem]/path:inline-flex" data-changed-file-tags>
          {workspaceTag(entry) && <span className="max-w-[10ch] shrink-0 truncate text-sky-300/75" title={workspaceTag(entry)!}>
            <span className="@min-[28rem]/path:hidden">wt</span>
            <span className="hidden @min-[28rem]/path:inline">{workspaceTag(entry)}</span>
          </span>}
          {entry.provenance === "command_observation" && (
            <span className="text-violet-300/75" title="Observed from a shell command (turn-end Git snapshot), not an Edit/Write tool call">
              <Terminal aria-hidden="true" className="h-3 w-3 @min-[28rem]/path:hidden" />
              <span className="sr-only @min-[28rem]/path:not-sr-only">via command</span>
            </span>
          )}
          {entry.binary && <span className="text-white/45" title="binary">
            <span className="@min-[28rem]/path:hidden">bin</span>
            <span className="hidden @min-[28rem]/path:inline">binary</span>
          </span>}
          {entry.truncated && <span className="text-amber-300/75" title="truncated">
            <Scissors aria-hidden="true" className="h-3 w-3 @min-[28rem]/path:hidden" />
            <span className="sr-only @min-[28rem]/path:not-sr-only">truncated</span>
          </span>}
        </span>
      </span>
      {entry.in_repo !== false && (
        <span className={`shrink-0 ${entry.commit_state === "committed" ? "text-emerald-300" : "text-white/55"}`}
          title={`${stateLabel}${entry.commit_reason ? ` — ${entry.commit_reason}` : ""}`}>
          <StateIcon aria-hidden="true" className="h-3 w-3" />
          <span className="sr-only">{stateLabel}</span>
        </span>
      )}
      <span className={`w-4 shrink-0 rounded-sm text-center text-caption font-semibold ${meta.cls}`} title={meta.label}>
        {meta.badge}
      </span>
      <span className="shrink-0 whitespace-nowrap text-right text-caption tabular-nums leading-4">
        {(entry.additions ?? 0) > 0 && <span className="text-emerald-300">+{entry.additions}</span>}
        {(entry.additions ?? 0) > 0 && (entry.deletions ?? 0) > 0 && " "}
        {(entry.deletions ?? 0) > 0 && <span className="text-rose-300">−{entry.deletions}</span>}
      </span>
    </>
  );
  const rowClass = "flex min-h-6 w-full items-center gap-1 px-1.5";

  return entry.has_content ? (
    <button
      type="button"
      onClick={() => onOpen(entry)}
      className={`${rowClass} touch-manipulation transition-colors hover:bg-white/[0.05] active:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70`}
      aria-label={`Open ${meta.label.toLowerCase()} diff for ${path}`}
    >
      {content}
    </button>
  ) : (
    <div
      className={`${rowClass} opacity-65`}
      title={entry.binary ? `${path} — binary file` : `${path} — no diff available`}
    >
      {content}
    </div>
  );
}

export default function ChangedFilesRow({
  summary,
  variant = "inline",
  onCommit,
  expanded: controlledExpanded,
  onExpandedChange,
  onDecision,
  decisionBusy = false,
  scopeLabel = "Changed files",
  panel,
  panelWidth,
  leading,
}: {
  /** Dock only: open panel width in px, centered over the header; omitted = header width. */
  panelWidth?: number | null;
  /** Dock only: another segment (agents) on the left of the same line. */
  leading?: React.ReactNode;
  /** Dock only: replaces the file list in the expanded overlay panel. */
  panel?: React.ReactNode;
  /** Title for the continuous diff document opened from this list. */
  scopeLabel?: string;
  summary: ChangedFilesSummary;
  variant?: "inline" | "dock" | "section";
  onCommit?: CommitChangedFiles;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onDecision?: (files: ChangedFileEntry[], ignored: boolean) => Promise<void>;
  decisionBusy?: boolean;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(() => new Set());
  const togglePath = (key: string) => setCollapsedPaths((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const [internalExpanded, setInternalExpanded] = useState(false);
  const expanded = controlledExpanded ?? internalExpanded;
  const fold = useFoldPanel(variant === "dock" && expanded);
  const setExpanded = (next: boolean) => {
    if (controlledExpanded === undefined) setInternalExpanded(next);
    onExpandedChange?.(next);
  };
  const reposHref = useMemo(() => buildReposHref(summary), [summary]);
  const repoGroups = useMemo(() => buildChangedFileGroups(summary.files), [summary.files]);
  const openEntry = useMemo(
    () => summary.files.find((entry) => entryKey(entry) === openKey) ?? null,
    [openKey, summary.files],
  );
  const openDocument = openEntry && (
    <OpenScopeDocument
      files={summary.files}
      scopeLabel={scopeLabel}
      initialId={snapshotEntryId(openEntry)}
      onClose={() => setOpenKey(null)}
    />
  );

  if (!summary.files.length) return null;
  const commitHash = verifiedCommitLabel(summary);
  const actionable = actionableSummary(summary);
  const isDock = variant === "dock";
  const header = (
    <div
      className={`group/changed-files @container/header flex min-h-8 min-w-0 items-center text-caption ${
        isDock
          ? "overflow-hidden rounded-t-lg bg-white/[0.055] text-white/75"
          : "text-white/60"
      }`}
    >
      {leading}
      {leading && <span aria-hidden="true" className="h-4 w-px shrink-0 bg-white/15" />}
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        data-changed-files-toggle
        className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 px-2 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 motion-reduce:transition-none sm:min-h-7"
      >
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "" : "-rotate-90"}`} />
        <span
          data-changed-files-summary
          className="flex min-w-0 items-center gap-x-4 overflow-hidden"
        >
          {/* The dock is the conversation total: one figure at every width,
              labelled so it doesn't read as a copy of the last reply's row. */}
          <span className={`flex min-w-0 items-center gap-1.5 ${isDock ? "" : "@min-[32rem]/header:hidden"}`}>
            <span className="min-w-0 truncate font-medium text-white/80">
              {isDock ? <span className={leading ? "hidden @min-[36rem]/header:inline" : ""}>All changes: </span> : ""}{summary.total_files} file{summary.total_files === 1 ? "" : "s"}{isDock ? "" : " changed"}
            </span>
            <span className="flex shrink-0 gap-1 tabular-nums">
              {summary.total_additions > 0 && <span className="text-emerald-300">+{summary.total_additions}</span>}
              {summary.total_deletions > 0 && <span className="text-rose-300">−{summary.total_deletions}</span>}
            </span>
          </span>
          {!isDock && <span className="hidden min-w-0 items-center gap-x-4 overflow-hidden @min-[32rem]/header:flex">
            {repoGroups.map((group) => (
              <RepositorySummary
                key={group.key}
                label={group.label}
                files={group.files.map((file) => file.entry)}
              />
            ))}
          </span>}
        </span>
      </button>
      {commitHash && (
        <span
          className="mx-0.5 inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-emerald-300/25 bg-emerald-400/10 px-2 text-caption font-semibold text-emerald-200"
          title={`Committed as ${commitHash}`}
          aria-label={`Committed as ${commitHash}`}
        >
          <Check aria-hidden="true" className="h-3 w-3" />
          <span>Committed</span>
        </span>
      )}
      {onCommit && !commitHash && actionable.total_files > 0 && (
        <button
          type="button"
          onClick={() => { void onCommit(actionable); }}
          aria-label="Commit only these changes"
          title="Commit only these changes"
          className="mx-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center self-center rounded-md border border-emerald-300/25 bg-emerald-400/10 text-emerald-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-[background-color,border-color,color,transform] duration-150 hover:border-emerald-300/45 hover:bg-emerald-400/20 hover:text-emerald-100 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/70 motion-reduce:transition-none sm:h-7 sm:w-auto sm:gap-1.5 sm:px-2.5"
        >
          <GitCommitHorizontal className="h-3.5 w-3.5" />
          <span className="hidden text-caption font-semibold sm:inline">Commit</span>
        </button>
      )}
      <Link
        to={reposHref}
        aria-label="Open full diff viewer"
        title="Open full diff viewer"
        className="flex h-8 w-8 shrink-0 items-center justify-center border-l border-white/5 text-white/50 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 motion-reduce:transition-none sm:h-7 sm:w-7"
      >
        <ExternalLink className="h-3.5 w-3.5" />
      </Link>
    </div>
  );
  const fileList = (
    <div className="border-white/5">
      {repoGroups.map((group, groupIndex) => {
        const additions = group.files.reduce(
          (total, file) => total + (file.entry.additions ?? 0),
          0,
        );
        const deletions = group.files.reduce(
          (total, file) => total + (file.entry.deletions ?? 0),
          0,
        );
        const repoExpanded = !collapsedPaths.has(group.key);
        return (
          <section
            key={group.key}
            aria-label={`${group.label} changed files`}
            className={groupIndex > 0 ? "border-t border-white/10" : ""}
          >
            {repoGroups.length > 1 && <button
              type="button"
              aria-expanded={repoExpanded}
              aria-label={`${group.label} changed files`}
              title={group.label}
              onClick={() => togglePath(group.key)}
              className="flex min-h-7 w-full items-center gap-1.5 border-b border-white/5 bg-white/[0.035] px-2 text-caption font-semibold uppercase tracking-[0.08em] text-white/55 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70"
            >
              <ChevronDown aria-hidden="true" className={`h-3 w-3 shrink-0 ${repoExpanded ? "" : "-rotate-90"}`} />
              <FolderGit2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-sky-300/65" />
              <span className="min-w-0 flex-1 truncate text-left text-white/70">{group.label}</span>
              <span className="flex shrink-0 items-center gap-1.5 font-normal normal-case tracking-normal">
                <span className="text-white/40">
                  {group.files.length} file{group.files.length === 1 ? "" : "s"}
                </span>
                <span className="flex gap-1 tabular-nums">
                  {additions > 0 && <span className="text-emerald-300/80">+{additions}</span>}
                  {deletions > 0 && <span className="text-rose-300/80">−{deletions}</span>}
                </span>
              </span>
            </button>}
            {(repoGroups.length === 1 || repoExpanded) && <PathTreeView
              nodes={group.tree}
              groupKey={group.key}
              collapsedPaths={collapsedPaths}
              onToggle={togglePath}
              fileKey={({ entry }) => entryKey(entry)}
              directoryRowClassName="min-h-7"
              maxIndentDepth={4}
              renderDirectoryTrailing={(node) => (
                <span className="shrink-0 px-1 text-caption tabular-nums text-white/40" aria-label={`${node.fileCount} file${node.fileCount === 1 ? "" : "s"}`}>{node.fileCount}</span>
              )}
              renderFile={({ entry }, depth) => (
                <div className="flex min-w-0 items-center" style={{ paddingLeft: `${Math.min(depth, 4) * 10}px` }} data-changed-file-row>
                  <div className="min-w-0 flex-1">
                    <FileRow entry={entry} onOpen={(file) => setOpenKey(entryKey(file))} />
                  </div>
                  {onDecision && entry.snapshot_version && (entry.ignored || entry.commit_state !== "committed") && (
                    <button type="button" disabled={decisionBusy}
                      aria-label={`${entry.ignored ? "Restore" : "Ignore"} ${displayPathForChangedFile(entry)}`}
                      title={entry.ignored ? "Restore ignored change" : "Ignore change"}
                      className="flex h-6 w-6 shrink-0 items-center justify-center text-white/60 hover:bg-white/10 hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400 disabled:opacity-40"
                      onClick={() => { void onDecision([entry], !entry.ignored); }}>
                      {entry.ignored ? <RotateCcw className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                    </button>
                  )}
                </div>
              )}
            />}
          </section>
        );
      })}
    </div>
  );

  const surfaceClass = variant === "dock"
    ? "border-transparent bg-transparent"
    : "border-white/10 bg-slate-900/60";

  if (variant === "section") return (
    <>
      {expanded && fileList}
      {openDocument}
    </>
  );

  return (
    <div className={`self-start flex w-full max-w-full flex-col rounded-lg border ${isDock ? "" : "overflow-hidden"} ${surfaceClass}`}>
      {/* TASK-3188: the open panel overlays above the header instead of
          resizing the dock, so opening never moves the header sideways. */}
      {isDock && fold.mounted && (
        <div
          {...fold.panelProps}
          data-changed-files-panel
          className="floating-glass-surface floating-changed-files-dock dock-panel-in absolute bottom-full max-h-[min(52dvh,28rem)] overflow-y-auto rounded-t-lg border-b border-white/5 scrollbar-thin"
          style={panelWidth
            ? { width: `${panelWidth}px`, left: `calc(50% - ${panelWidth / 2}px)` }
            : { left: 0, right: 0 }}
        >
          {panel ?? fileList}
        </div>
      )}
      {header}
      {variant === "inline" && expanded && <div className="border-t border-white/5">{fileList}</div>}
      {openDocument}
    </div>
  );
}
