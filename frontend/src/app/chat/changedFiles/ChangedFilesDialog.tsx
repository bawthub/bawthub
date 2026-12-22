"use client";

import React from "react";
import { ChevronDown, GitCommitHorizontal } from "lucide-react";
import FileTypeIcon from "@/app/_components/FileTypeIcon";
import { Select } from "@/lib/ui";
import DiffDocumentModal from "../../diffs/DiffDocumentModal";
import { DiffFileRowButton, type DiffFileListActions } from "../../diffs/DiffFileNavigator";
import { splitDiffPath } from "../../diffs/document";
import { snapshotDiffEntries, snapshotEntryId } from "./diffDocument";
import { fileCount, resolveRepoScope, type DockRepo, type RepoScope } from "./dockRepos";
import { displayPathForChangedFile } from "./fileTree";
import { snapshotKey } from "./reconciliation";
import type { ChangedFileEntry, CommitChangedFiles } from "./types";
import { useChangedFilesActions } from "./useChangedFilesActions";
import type { useChangedFilesDock } from "./useChangedFilesDock";

const ALL_REPOS = "";

/** Ignored files stay out of the diff and every commit, and can be brought back here. */
function IgnoredFiles({ files, busy, onRestore }: {
  files: ChangedFileEntry[];
  busy: boolean;
  onRestore: (file: ChangedFileEntry) => void;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <section aria-label="Ignored files" className="border-t border-white/10">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-body text-white/70 hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70"
      >
        <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} />
        Ignored ({files.length})
      </button>
      {open && (
        <ul>
          {files.map((file) => {
            const path = displayPathForChangedFile(file);
            const { directory, basename } = splitDiffPath(path);
            return (
              <li key={snapshotKey(file)} className="flex items-stretch">
                <span title={path} className="flex min-h-11 min-w-0 flex-1 items-start gap-2 px-3 py-1.5">
                  <FileTypeIcon path={path} className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1 font-mono">
                    <span className="block truncate text-body text-white/75">{basename}</span>
                    <span className="block truncate text-caption text-white/50">{file.repo_label ? `${file.repo_label}/` : ""}{directory}</span>
                  </span>
                </span>
                {file.snapshot_version && (
                  <DiffFileRowButton action={{
                    label: "Restore", ariaLabel: `Restore ${path}`, title: "Restore ignored change", disabled: busy, run: () => onRestore(file),
                  }} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * TASK-3775: the diff pop-up behind the bar above the composer. It opens on one
 * repository or on all of them, and the repo menu moves between the two. Commit
 * all covers every repository, whatever the menu shows. The file list carries
 * the per-file and latest-reply actions. It stays open when its last file is
 * ignored or committed, so the choice can be undone.
 */
export default function ChangedFilesDialog({ dock, files, repos, sessionId, onCommit, replying, initialScope, startWithFiles, restoreKey, onClose }: {
  dock: ReturnType<typeof useChangedFilesDock>;
  files: ChangedFileEntry[];
  repos: DockRepo[];
  sessionId: string | null;
  onCommit?: CommitChangedFiles;
  replying: boolean;
  /** null = every repository. */
  initialScope: RepoScope | null;
  /** Open on the list of files (narrow screens, where it covers the diff). */
  startWithFiles?: boolean;
  restoreKey: string;
  onClose: () => void;
}) {
  const [scope, setScope] = React.useState(initialScope);
  const [jump, setJump] = React.useState<{ id: string; nonce: number; focus: false } | null>(null);
  const actions = useChangedFilesActions({ dock, sessionId, onCommit, replying, onCommitted: onClose });
  const { decisions, commitAll, commitTurn } = actions;
  const active = resolveRepoScope(repos, scope);
  const entries = React.useMemo(() => snapshotDiffEntries([{ key: "all", label: "All repos", files }]), [files]);
  const fileById = React.useMemo(() => new Map(files.map((file) => [snapshotEntryId(file), file])), [files]);
  const shown = active ? entries.filter((entry) => entry.groupKey === active.key) : entries;

  const choose = (key: string) => {
    setScope(repos.find((repo) => repo.key === key) ?? null);
    // One repo starts at its first file; back to all keeps the file being read.
    const first = key === ALL_REPOS ? null : entries.find((entry) => entry.groupKey === key);
    if (first) setJump((last) => ({ id: first.id, nonce: (last?.nonce ?? 0) + 1, focus: false }));
  };

  const fileActions: DiffFileListActions = {
    rowAction: (id) => {
      const file = fileById.get(id);
      if (!actions.canIgnore || !file?.snapshot_version || file.commit_state === "committed") return null;
      return {
        label: "Ignore",
        ariaLabel: `Ignore ${displayPathForChangedFile(file)}`,
        title: "Leave this file out of commits",
        disabled: decisions.busy,
        run: () => { void decisions.change([file], true); },
      };
    },
    // These cover whole replies, not the repo picked above, so a filtered view says so.
    menu: [
      ...(commitTurn ? [{ key: "commit-turn", label: commitTurn.label, detail: `${commitTurn.detail}${active ? ", all repos" : ""}`, disabled: actions.sending, run: () => { void commitTurn.run(); } }] : []),
      ...actions.ignoreScopes.map(({ key, scope: name, files: targets }) => ({
        key, label: "Ignore all", detail: `${name} · ${fileCount(targets.length)}${active ? ", all repos" : ""}`, disabled: decisions.busy,
        run: () => { void decisions.change(targets, true); },
      })),
    ],
    footer: (
      <>
        {decisions.error && <p role="alert" className="px-3 py-2 text-caption text-rose-300">{decisions.error}</p>}
        {actions.ignored.length > 0 && (
          <IgnoredFiles files={actions.ignored} busy={decisions.busy} onRestore={(file) => { void decisions.change([file], false); }} />
        )}
      </>
    ),
  };

  return (
    <DiffDocumentModal
      entries={shown}
      title={active ? "Repo diff" : "Full diff"}
      restoreKey={restoreKey}
      startWithFiles={startWithFiles}
      jumpRequest={jump}
      fileActions={fileActions}
      onClose={onClose}
      emptyState={
        <div className="px-4 py-12 text-center text-body text-white/55">
          No changes left to review.{actions.ignored.length > 0 && " Ignored files can be restored from the file list."}
        </div>
      }
      toolbar={
        <>
          <Select
            value={active?.key ?? ALL_REPOS}
            onChange={choose}
            options={[
              { value: ALL_REPOS, label: "All repos" },
              ...repos.map((repo) => ({ value: repo.key, label: repo.label, description: fileCount(repo.files) })),
            ]}
            menuZIndex={10000}
            menuMinWidth={220}
            className="min-w-0 max-w-xs flex-1"
            triggerClassName="min-h-11"
          />
          {commitAll && (
            <button
              type="button"
              title="Review changes across all repos"
              disabled={actions.sending}
              onClick={() => { void commitAll.run(); }}
              className="ml-auto inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-300/25 bg-emerald-400/10 px-3 text-body font-semibold text-emerald-200 transition-colors hover:border-emerald-300/45 hover:bg-emerald-400/20 hover:text-emerald-100 active:bg-emerald-400/30 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/70 motion-reduce:transition-none"
            >
              <GitCommitHorizontal aria-hidden className="h-4 w-4" />
              {commitAll.label}
            </button>
          )}
        </>
      }
    />
  );
}
