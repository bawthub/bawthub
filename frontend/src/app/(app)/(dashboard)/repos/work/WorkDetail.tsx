"use client";

import { useMemo, useState } from "react";
import { ArrowLeft, GitBranch, SquareCheckBig } from "lucide-react";
import Link from "@/lib/AppLink";
import { isDone, type WorkRow } from "@/lib/repoWork";
import { timeAgo } from "@/lib/dates";
import { ViewTabs } from "@/lib/ui/ViewTabs";
import ContinuousDiffViewer from "@/app/diffs/ContinuousDiffViewer";
import DiffDocumentModal from "@/app/diffs/DiffDocumentModal";
import { shortHash } from "@/app/tasks/taskCommits/entries";
import { TaskTag } from "@/app/tasks/TaskTag";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { WORKSPACE_HEIGHT } from "../pageScroll";
import RepoFileTreeView from "../RepoFileTreeView";
import { PaneResizeHandle } from "../RepoWorkspaceChrome";
import { useRepoPaneWidths } from "../useRepoPaneWidths";
import { useRepoWorkspaceLayout } from "../useRepoWorkspaceLayout";
import { workspaceDiffEntries } from "../workspace/diffDocument";
import GroupedFileRail from "../workspace/GroupedFileRail";
import type { WorkspaceModel } from "@/lib/repoWorkspace";
import { commitEntries, commitFiles, useCommitSet } from "./commitSet";
import { limitGroups, rowGroup } from "./rowGroups";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { unexplainedText, WorkOwners, WorkStatus } from "./WorkRowParts";
import { Notice } from "@/lib/ui/Notice";
import RetryButton from "../../tasks/_components/RetryButton";

const PANE = "rounded-xl border border-sky-200/[0.12] shadow-[0_6px_18px_rgba(2,6,23,0.18)]";
const LINK = "inline-flex min-h-9 items-center gap-1.5 rounded-md px-1.5 text-body text-[#89daff] hover:bg-white/[0.05] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70";

type View = "edits" | "turns" | "commits";

/** One piece of work: its files by change, turn or commit, beside the full diff. */
export default function WorkDetail({ row, repoName, model, fingerprint, userId, current, backHref }: {
  row: WorkRow;
  repoName: string;
  model: WorkspaceModel;
  fingerprint: string;
  userId: string;
  /** False while saved or dropped data is shown: nothing can be requested. */
  current: boolean;
  backHref: string;
}) {
  const openTask = useTaskModalStore((state) => state.openTask);
  const now = useMinuteNow();
  const { containerRef, width, layout } = useRepoWorkspaceLayout();
  const { fileWidth, resize } = useRepoPaneWidths(width);
  const commits = useCommitSet(row.commits.length ? row : null);

  const fileKeys = useMemo(() => row.fileKeys.filter((key) => model.filesByKey[key]), [model.filesByKey, row.fileKeys]);
  const editGroup = useMemo(() => rowGroup(row, fileKeys, model.attributionByKey), [fileKeys, model.attributionByKey, row]);
  const turnGroups = useMemo(() => limitGroups(model.turnGroups, fileKeys), [fileKeys, model.turnGroups]);
  const committed = useMemo(() => commitFiles(row.repoId, commits.data), [commits.data, row.repoId]);

  // Staged and unstaged parts of one file are listed apart but are one file.
  const editedFiles = new Set(fileKeys.map((key) => `${model.filesByKey[key].repoId}\0${model.filesByKey[key].path}`)).size;

  const views: Array<{ key: View; label: string; count?: number }> = [
    ...(row.fileKeys.length ? [{ key: "edits" as const, label: "Uncommitted", count: editedFiles }] : []),
    ...(turnGroups.some((group) => group.kind === "turn") ? [{ key: "turns" as const, label: "By turn" }] : []),
    ...(row.commits.length ? [{ key: "commits" as const, label: "Commits", count: row.commitCount }] : []),
  ];
  const [picked, setPicked] = useState<View | null>(null);
  // Edits that get committed while this is open leave their view; show the commits then.
  const view = views.find((item) => item.key === picked)?.key ?? views[0]?.key ?? "edits";

  const entries = useMemo(
    () => view === "commits" ? commitEntries(row, repoName, commits.data) : workspaceDiffEntries(fileKeys, model.filesByKey, model.attributionByKey),
    [commits.data, fileKeys, model.attributionByKey, model.filesByKey, repoName, row, view],
  );
  const documentKey = `repos-work:${row.id}:${view === "commits" ? "commits" : "edits"}`;
  const [active, setActive] = useState<string | null>(null);
  const activeKey = active && entries.some((entry) => entry.id === active) ? active : entries[0]?.id ?? null;
  const [jump, setJump] = useState<{ id: string; nonce: number } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [diffOpen, setDiffOpen] = useState(false);
  const narrow = layout === "mobile";

  function select(id: string, open: boolean) {
    setActive(id);
    setJump((before) => ({ id, nonce: (before?.nonce ?? 0) + 1 }));
    if (narrow && open) setDiffOpen(true);
  }

  const error = commits.error instanceof Error ? commits.error.message : null;
  const rail = view === "commits" ? (
    <div className={`bg-slate-900/45 px-1.5 pb-2 ${narrow ? "" : "h-full overflow-y-auto"}`}>
      <ul className="border-b border-white/[0.07] px-1.5 py-2" aria-label="Commits">
        {row.commits.map((commit) => (
          <li key={commit.hash} className="flex gap-2 py-1 text-caption text-white/80">
            <code className="shrink-0 text-white/60">{shortHash(commit.hash)}</code>
            <span className="min-w-0 [overflow-wrap:anywhere]">{commit.subject}</span>
          </li>
        ))}
        {row.commitCount > row.commits.length && <li className="py-1 text-caption text-white/60">Newest {row.commits.length} of {row.commitCount} commits</li>}
      </ul>
      {error ? <Notice tone="error" size="sm" className="my-2" action={<RetryButton onRetry={() => void commits.refetch()} retrying={commits.isFetching} />}>{error}</Notice>
        : commits.isLoading ? <p role="status" className="px-2 py-4 text-body text-white/60">Reading commits…</p>
          : <div className="pt-1.5"><RepoFileTreeView files={committed} groupKey="commits" activeKey={activeKey} collapsedPaths={collapsed} forceExpanded={false}
            getIdentityKey={(file) => file.id} getCommit={(file) => file.commit} onSelect={(file) => select(file.id, true)}
            onToggle={(key) => setCollapsed((before) => { const next = new Set(before); if (!next.delete(key)) next.add(key); return next; })} /></div>}
    </div>
  ) : (
    <GroupedFileRail key={row.id} groups={view === "turns" ? turnGroups : [editGroup]} filesByKey={model.filesByKey} attributionByKey={model.attributionByKey}
      fingerprint={fingerprint} userId={userId} activeKey={activeKey} pageScroll={narrow}
      onSelect={(key, _group, scrub) => select(key, !scrub)} />
  );

  const title = view === "commits" ? "Commits" : "Uncommitted changes";
  const branch = row.branch ?? (row.mainFolder ? "Main folder" : null);
  const emptyState = (
    <div className="px-4 py-12 text-center text-body text-white/60">
      {view === "commits" ? (error ? "The commits didn't load." : commits.isLoading ? "Reading commits…" : "These commits changed no files.") : "These changes are no longer here."}
    </div>
  );

  return (
    <div ref={containerRef} className={`flex min-w-0 flex-col ${narrow ? "" : `${WORKSPACE_HEIGHT} min-h-0`}`}>
      <header className="shrink-0 px-1 pb-2 pt-1.5">
        <div className="flex items-center justify-between gap-3">
          <Link href={backHref} className={LINK}><ArrowLeft className="h-4 w-4" aria-hidden />Back to changes</Link>
          <span className="truncate text-caption text-[#a3b4cd]">{repoName}{row.updatedAt ? ` · ${timeAgo(row.updatedAt, now)}` : ""}</span>
        </div>
        <h1 className="mt-1 line-clamp-3 px-1.5 text-reading font-semibold leading-snug text-white [overflow-wrap:anywhere]">
          {row.task && <TaskTag shortId={row.task.shortId} className="mr-2 align-[1px]" />}{row.title}
        </h1>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 px-1.5 text-caption text-[#a3b4cd]">
          <WorkOwners row={row} max={4} />
          {row.unexplained > 0 && <span className="text-[#fcd68a]">{unexplainedText(row)}</span>}
          <WorkStatus row={row} />
          {isDone(row) && row.release && <span>{row.release}</span>}
          {!isDone(row) && branch && <span className="inline-flex min-w-0 items-center gap-1"><GitBranch className="h-3 w-3 shrink-0" aria-hidden /><span className="[overflow-wrap:anywhere]">{row.ownership !== "known" && row.branch ? `Branch: ${branch}` : branch}</span></span>}
          {row.landed > 0 && <span>{row.landed} commit{row.landed === 1 ? "" : "s"} already merged</span>}
          {row.task?.id && <button type="button" onClick={() => openTask(row.task!.id!)} className={LINK}><SquareCheckBig className="h-3.5 w-3.5" aria-hidden />View task</button>}
        </div>
        {(!current || row.stale) && row.fileKeys.length > 0 && (
          <Notice tone="warning" className="mt-1.5">
            Saved copy. Commits can be requested once this is up to date.
          </Notice>
        )}
        {views.length > 1 && <div className="mt-1.5"><ViewTabs label="Changes shown" idBase="repo-work" panel={false} items={views} value={view} onChange={setPicked} /></div>}
      </header>

      {narrow ? <section className={`min-w-0 overflow-clip ${PANE}`} aria-label="Changed files">{rail}</section> : (
        <div className="flex min-h-0 min-w-0 flex-1 gap-0.5 pb-1.5">
          <section className={`min-h-0 shrink-0 overflow-hidden ${PANE}`} aria-label="Changed files"
            style={{ width: Math.min(Math.max(fileWidth, 300), Math.max(260, width - 520)) }}>{rail}</section>
          <PaneResizeHandle label="Resize files and diff" onPointerDown={resize} />
          <main className={`min-h-0 min-w-0 flex-1 overflow-hidden ${PANE}`} aria-label="File diffs">
            <ContinuousDiffViewer key={documentKey} entries={entries} title={title} navigator="external" hideFilesButton
              restoreKey={documentKey} onActiveChange={setActive} jumpRequest={jump} emptyState={emptyState} />
          </main>
        </div>
      )}
      {narrow && diffOpen && (
        <DiffDocumentModal key={documentKey} entries={entries} title={title} initialId={activeKey} onActiveChange={setActive}
          navigator="external" hideFilesButton emptyState={emptyState} onClose={() => setDiffOpen(false)}
          leadingControl={<button type="button" onClick={() => setDiffOpen(false)} className="min-h-11 shrink-0 rounded-lg px-2 text-body text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">Files</button>} />
      )}
    </div>
  );
}
