"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, Search, X } from "lucide-react";
import type { RepoFileEntry } from "./api";
import ChangeSummaryBadge from "./ChangeSummaryBadge";
import { summarizeChanges } from "./changeSummary";
import RepoFileTreeView from "./RepoFileTreeView";
import { PAGE_SCROLL_LIST_PROPS, STICKY_ROW_TOP } from "./pageScroll";
export { orderRepoFiles } from "./fileOrdering";

function CollapsePaneButton({ onCollapse }: { onCollapse?: () => void }) {
  if (!onCollapse) return null;
  return (
    <button
      type="button"
      onClick={onCollapse}
      aria-label="Collapse changed files pane"
      title="Collapse changed files"
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white/40 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
    >
      <ChevronLeft className="h-4 w-4" />
    </button>
  );
}

export default function FileList({
  files,
  activeFile,
  onSelect,
  onCollapse,
  pageScroll = false,
}: {
  files: RepoFileEntry[];
  activeFile: RepoFileEntry | null;
  onSelect: (file: RepoFileEntry) => void;
  onCollapse?: () => void;
  /** Scroll with the page instead of in the list's own scroller (phones, TASK-2500). */
  pageScroll?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(() => new Set());
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle
      ? files.filter((file) => `${file.path} ${file.origPath ?? ""}`.toLowerCase().includes(needle))
      : files;
  }, [files, query]);
  const groups = [
    { id: "staged", title: "Staged", files: filtered.filter((file) => file.staged) },
    { id: "changes", title: "Changes", files: filtered.filter((file) => !file.staged && file.status !== "?") },
    { id: "untracked", title: "Untracked", files: filtered.filter((file) => file.status === "?") },
  ].filter((group) => group.files.length > 0);
  const forceExpanded = query.trim().length > 0;
  const activeKey = activeFile ? `${activeFile.staged ? "1" : "0"}\0${activeFile.path}` : null;

  function togglePath(path: string) {
    if (forceExpanded) return;
    setCollapsedPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path); else next.add(path);
      return next;
    });
  }

  if (files.length === 0) {
    return (
      <div className="relative flex h-full min-h-48 items-center justify-center bg-slate-900/45 px-4 text-center text-caption text-white/40">
        <div className="absolute right-1.5 top-1.5"><CollapsePaneButton onCollapse={onCollapse} /></div>
        Working tree clean
      </div>
    );
  }

  return (
    <div className={`flex flex-col bg-slate-900/45 ${pageScroll ? "" : "h-full min-h-0 overflow-hidden"}`}>
      <div className="flex items-center gap-1 border-b border-white/[0.07] p-1.5">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-slate-950/45 px-2 focus-within:ring-1 focus-within:ring-sky-400/35">
          <Search className="h-4 w-4 shrink-0 text-white/30" />
          <span className="sr-only">Filter changed files</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Filter ${files.length} changed files`}
            className="min-w-0 flex-1 bg-transparent text-reading text-white/85 outline-none placeholder:text-white/25 sm:text-caption"
          />
          {query && (
            <button type="button" onClick={() => setQuery("")} aria-label="Clear file filter" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white/35 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </label>
        <CollapsePaneButton onCollapse={onCollapse} />
      </div>
      <div {...(pageScroll ? PAGE_SCROLL_LIST_PROPS : {})} className={pageScroll ? undefined : "min-h-0 flex-1 overflow-y-auto"}>
        {groups.length > 0 ? groups.map((group) => (
          <section key={group.id}>
            <div className={`sticky ${STICKY_ROW_TOP} z-10 flex h-6 items-center justify-between border-b border-white/[0.06] bg-slate-900 px-2 text-caption font-semibold uppercase tracking-wide text-white/40`}>
              <span>{group.title}</span><ChangeSummaryBadge summary={summarizeChanges(group.files)} className="font-normal normal-case tracking-normal" />
            </div>
            <RepoFileTreeView
              files={group.files}
              groupKey={group.id}
              activeKey={activeKey}
              collapsedPaths={collapsedPaths}
              forceExpanded={forceExpanded}
              getIdentityKey={(file) => `${file.staged ? "1" : "0"}\0${file.path}`}
              onToggle={togglePath}
              onSelect={onSelect}
            />
          </section>
        )) : (
          <div className="px-3 py-8 text-center text-caption text-white/35">No changed files match “{query}”</div>
        )}
      </div>
    </div>
  );
}
