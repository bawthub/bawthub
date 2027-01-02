"use client";

import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import FileTypeIcon from "@/app/_components/FileTypeIcon";
import { PathDetail } from "@/app/_components/PathDetail";
import DiffContentBody from "./DiffContentBody";
import {
  changeKindLabel,
  estimateSectionHeight,
  splitDiffPath,
  type DiffDocumentEntry,
} from "./document";
import type { FetchLimiter } from "./fetchLimiter";
import OwnershipStrip from "./OwnershipStrip";
import { diskKey } from "./fileTreeApi";
import FolderCrumbs from "./FolderCrumbs";
import type { RepoPlace } from "./useDirectoryBrowser";
import FullFileAction from "./FullFileAction";

/**
 * One file block in the continuous document. The header renders immediately;
 * the body mounts (and its content query enables) once the section nears the
 * viewport or is a jump target, then stays mounted so expanded context survives.
 * The block flows naturally — it never owns a vertical scroll region.
 */

const KIND_TONE: Record<string, string> = {
  added: "text-emerald-200 bg-emerald-400/15",
  modified: "text-amber-200 bg-amber-400/15",
  deleted: "text-rose-200 bg-rose-400/15",
  renamed: "text-sky-200 bg-sky-400/15",
  untracked: "text-emerald-200 bg-emerald-400/10",
};

function SourceBadge({ entry }: { entry: DiffDocumentEntry }) {
  const live = entry.source.kind === "workspace";
  return (
    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${live ? "bg-emerald-400/10 text-emerald-100/85" : "bg-violet-400/10 text-violet-100/85"}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${live ? "bg-emerald-300" : "bg-violet-300"}`} />
      {entry.sourceLabel}
    </span>
  );
}

function SectionCounts({ entry }: { entry: DiffDocumentEntry }) {
  if (entry.additions == null || entry.deletions == null) {
    return <span className="shrink-0 text-caption text-white/45">± unknown<span className="sr-only"> line counts</span></span>;
  }
  return (
    <span className="flex shrink-0 gap-1.5 text-caption tabular-nums">
      <span className="text-emerald-300"><span aria-hidden>+{entry.additions}</span><span className="sr-only">{entry.additions} additions</span></span>
      <span className="text-rose-300"><span aria-hidden>−{entry.deletions}</span><span className="sr-only">{entry.deletions} deletions</span></span>
    </span>
  );
}

export interface DiffDocumentSectionProps {
  entry: DiffDocumentEntry;
  index: number;
  total: number;
  /** Stable callback: (entry id, element | null). */
  onElement: (id: string, element: HTMLElement | null) => void;
  near: boolean;
  isJumpTarget: boolean;
  isActive: boolean;
  sideBySide: boolean;
  lineWrap: boolean;
  limiter: FetchLimiter;
  /** Stable callback. The path's folders open in the Directory tab. */
  onOpenFolder: (folder: RepoPlace) => void;
  /** `diskKey` of the folder that tab was opened at. */
  openFolder: string | null;
  /** How many of the innermost folders there is room for. */
  keepFolders: number;
  /** The folders get their own line under the name. */
  foldersBelow: boolean;
}

function DiffDocumentSection({
  entry,
  index,
  total,
  onElement,
  near,
  isJumpTarget,
  isActive,
  sideBySide,
  lineWrap,
  limiter,
  onOpenFolder,
  openFolder,
  keepFolders,
  foldersBelow,
}: DiffDocumentSectionProps) {
  const headingId = useId();
  const [mounted, setMounted] = useState(false);
  if (!mounted && (near || isJumpTarget)) setMounted(true);

  const entryId = entry.id;
  const sectionRef = useCallback((element: HTMLElement | null) => onElement(entryId, element), [entryId, onElement]);

  // Read by the queued fetch when it starts; jump targets and the active file go first.
  const priority = isJumpTarget ? 10 : isActive ? 5 : near ? 1 : 0;
  const priorityRef = useRef(priority);
  useEffect(() => { priorityRef.current = priority; }, [priority]);

  const handle = entry.content;
  const fetchable = mounted && handle != null && !entry.binary;
  const query = useQuery({
    queryKey: handle?.queryKey ?? ["diff-document-no-content", entry.id],
    queryFn: ({ signal }) => limiter.run(() => handle!.fetch(signal), { priority: priorityRef.current, signal }),
    enabled: fetchable,
    staleTime: handle?.staleTime ?? 0,
    gcTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  const { basename } = splitDiffPath(entry.path);
  const disk = entry.disk;
  // Full path — the real host location when known (/home/<user>/dev/bawthub/…),
  // else repo/…. Rendered like chat's tool stream: one line, the directory
  // ellipsizes first so the filename stays visible, copy button trailing.
  const root = (entry.pathRoot ?? entry.repoLabel).replace(/\/+$/, "");
  const fullPath = `${root}/${entry.path}`;
  const repoPrefix = disk && diskKey({ repoId: disk.repoId, path: "" });
  const crumbs = disk && repoPrefix != null && (
    <FolderCrumbs repoLabel={entry.repoLabel} path={disk.path} copyPath={fullPath} keep={keepFolders}
      openFolder={openFolder?.startsWith(repoPrefix) ? openFolder.slice(repoPrefix.length) : null}
      onOpen={(path) => onOpenFolder({ repoId: disk.repoId, path })} />
  );
  const renamedFrom = entry.oldPath && entry.oldPath !== entry.path ? entry.oldPath : null;
  const kind = entry.changeKind;
  const changedLinesHint = entry.additions != null && entry.deletions != null
    ? entry.additions + entry.deletions
    : null;
  // Unmounted or still-loading bodies hold their estimated height so the
  // document keeps its shape and only nearby sections count as "near".
  const hasBody = handle != null && !entry.binary;
  const settled = !hasBody || (mounted && (query.data != null || query.isError));
  const placeholderHeight = Math.max(64, estimateSectionHeight(entry) - 76);

  return (
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      data-diff-section={entry.id}
      // Same language as the file rail: sky wireframe box, glass-toned header
      // band, and a background lift (not a border) for the file being read.
      className={`mx-2 mt-4 overflow-clip rounded-lg border border-sky-200/[0.14] transition-colors duration-200 first:mt-3 motion-reduce:transition-none sm:mx-3 ${isActive ? "bg-sky-400/[0.055]" : "bg-slate-950"}`}
    >
      <header className="border-b border-sky-200/[0.14] bg-slate-800/70 bg-gradient-to-b from-sky-300/[0.08] to-transparent px-3 pb-2 pt-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
        <div className="flex min-w-0 items-start gap-2">
          <FileTypeIcon path={entry.path} className="mt-0.5 h-[18px] w-[18px] shrink-0" />
          <h3
            id={headingId}
            tabIndex={-1}
            data-diff-section-heading
            className={`min-w-0 truncate rounded font-mono text-reading font-semibold leading-6 text-white/95 outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 ${
              crumbs ? (foldersBelow ? "flex-1" : "max-w-[45%] flex-none") : "flex-1 sm:max-w-[45%] sm:flex-none"}`}
            title={basename}
          >
            {basename}
            <span className="sr-only">, file {index + 1} of {total}</span>
          </h3>
          {/* Desktop: full path fills the title row's spare width. */}
          {crumbs ? !foldersBelow && <div className="min-w-0 flex-1">{crumbs}</div> : (
            <div className="mt-[3px] hidden min-w-0 flex-1 sm:flex">
              <PathDetail path={fullPath} className="font-mono text-caption leading-5 text-white/60" />
            </div>
          )}
          <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-caption font-medium ${KIND_TONE[kind] ?? "bg-white/10 text-white/70"}`}>
            {changeKindLabel(kind)}
          </span>
          <FullFileAction entry={entry} />
        </div>
        {/* Mobile: the same single-line path on its own row under the name. */}
        {crumbs ? foldersBelow && <div className="-mb-2 -mt-3 pl-[13px] pr-12 pointer-fine:my-0 pointer-fine:pl-[22px]">{crumbs}</div> : (
          <div className="mt-0.5 flex pl-[26px] sm:hidden">
            <PathDetail path={fullPath} className="font-mono text-caption leading-5 text-white/60" />
          </div>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 pl-[26px] text-caption text-white/55">
          <span className="font-medium text-white/70">{entry.repoLabel}</span>
          <SourceBadge entry={entry} />
          {entry.snapshotLabel && <span>{entry.snapshotLabel}</span>}
          {entry.statusLabel && <span>{entry.statusLabel}</span>}
          {renamedFrom && (
            <span className="flex min-w-0 max-w-full items-center gap-1">
              <span className="shrink-0">renamed from</span>
              <PathDetail path={renamedFrom} copyValue={`${root}/${renamedFrom}`} className="font-mono text-white/45" />
            </span>
          )}
          <span className="ml-auto"><SectionCounts entry={entry} /></span>
        </div>
      </header>
      {entry.ownership && <OwnershipStrip ownership={entry.ownership} wrap />}
      <div style={settled ? undefined : { minHeight: placeholderHeight }}>
        {mounted || !handle || entry.binary ? (
          <DiffContentBody
            diff={query.data}
            loading={fetchable && query.isPending}
            error={query.error}
            onRetry={() => { void query.refetch(); }}
            ownership={entry.ownership}
            sideBySide={sideBySide}
            lineWrap={lineWrap}
            changedLinesHint={changedLinesHint}
            noContent={!handle && !entry.binary}
            binaryHint={entry.binary}
            embedded
          />
        ) : null}
      </div>
    </section>
  );
}

export default memo(DiffDocumentSection);
