"use client";

import { useState, type KeyboardEvent } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, File, Folder, Link } from "lucide-react";
import { fetchDirectory, type FileTreeEntry } from "./api";
import { busyClick } from "@/lib/pressFeedback";

type Props = { path: string; depth: number; selected: string | null; onSelect: (path: string) => void };

function Directory({ path, depth, selected, onSelect }: Props) {
  const query = useInfiniteQuery({
    queryKey: ["repo-files-tree", path],
    initialPageParam: 0,
    queryFn: ({ signal, pageParam }) => fetchDirectory(path, pageParam, signal),
    getNextPageParam: (last) => last.nextOffset ?? undefined,
    staleTime: 30_000, retry: false,
  });
  const entries = [...new Map((query.data?.pages.flatMap((p) => p.entries) ?? []).map((entry) => [entry.path, entry])).values()];
  return <ul role="group">
    {entries.map((entry) =>
      <Entry key={entry.path} entry={entry} depth={depth} selected={selected} onSelect={onSelect} />)}
    {query.isPending && <li role="none" className="p-3 text-body text-white/50">Loading directory…</li>}
    {query.isError && <li role="none" className="p-3 text-body text-rose-200">{query.error.message}
      <button type="button" className="min-h-11 px-2 underline" onClick={(event) => busyClick(event, () => query.refetch())}>Retry</button>
    </li>}
    {query.hasNextPage && <li role="none"><button type="button" disabled={query.isFetchingNextPage}
      className="min-h-11 px-3 text-body text-sky-200 hover:underline focus-visible:ring-2 focus-visible:ring-sky-400"
      onClick={() => void query.fetchNextPage()}>Load next 500 entries</button></li>}
    {query.data?.pages.at(-1)?.limitReached && <li role="none" className="p-3 text-body text-amber-200">Listing limit reached; further entries are omitted.</li>}
    {query.data?.pages[0]?.entries.length === 0 && <li role="none" className="p-3 text-body text-white/50">Empty directory.</li>}
  </ul>;
}

function Entry({ entry, depth, selected, onSelect }: Omit<Props, "path"> & { entry: FileTreeEntry }) {
  const [open, setOpen] = useState(false);
  const directory = entry.kind === "directory";
  const supported = directory || entry.kind === "file";
  const Icon = directory ? Folder : entry.kind === "symlink" ? Link : File;
  return <li role="treeitem" tabIndex={-1} aria-label={entry.name} aria-level={depth + 1}
    aria-expanded={directory ? open : undefined} aria-selected={selected === entry.path} aria-disabled={!supported}
    className="min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400"
    onClick={(event) => {
      event.stopPropagation();
      if ((event.target as HTMLElement).closest("button")) return;
      event.currentTarget.focus({ preventScroll: true });
      if (directory) setOpen((v) => !v); else if (supported) onSelect(entry.path);
    }}>
    <div style={{ paddingLeft: 12 + Math.min(depth, 12) * 12 }} title={entry.path}
      className={`flex min-h-11 min-w-0 items-center gap-2 py-2 pr-3 text-body hover:bg-sky-300/5 ${selected === entry.path ? "bg-sky-400/10 text-sky-100" : "text-white/75"}`}>
      {directory ? (open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />) : <span className="w-4 shrink-0" />}
      <Icon aria-hidden className="h-4 w-4 shrink-0 text-sky-200/60" />
      <span className="min-w-0 whitespace-pre-wrap break-all">{entry.name}</span>
      {!supported && <span className="ml-auto shrink-0 text-caption text-white/45">{entry.kind}</span>}
    </div>
    {directory && open && <Directory path={entry.path} depth={depth + 1} selected={selected} onSelect={onSelect} />}
  </li>;
}

function treeKey(event: KeyboardEvent<HTMLDivElement>) {
  if ((event.target as HTMLElement).closest("button")) return;
  const root = event.currentTarget;
  const rows = Array.from(root.querySelectorAll<HTMLElement>('[role="treeitem"]'));
  const row = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
  if (!row) {
    if (event.key === "ArrowDown") { event.preventDefault(); rows[0]?.focus(); }
    return;
  }
  const i = rows.indexOf(row);
  const expanded = row.getAttribute("aria-expanded");
  const next = event.key === "ArrowDown" ? rows[i + 1] : event.key === "ArrowUp" ? rows[i - 1]
    : event.key === "Home" ? rows[0] : event.key === "End" ? rows.at(-1) : null;
  if (next) { event.preventDefault(); next.focus(); }
  else if (event.key === "ArrowRight" && expanded !== null) {
    event.preventDefault(); if (expanded === "false") row.click(); else rows[i + 1]?.focus();
  } else if (event.key === "ArrowLeft") {
    event.preventDefault(); if (expanded === "true") row.click(); else row.parentElement?.closest<HTMLElement>('[role="treeitem"]')?.focus();
  } else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); row.click(); }
}

/** `pageScroll`: the tree scrolls with the page instead of in its own box (phones, TASK-2500). */
export default function FileTree({ selected, onSelect, pageScroll = false }: { selected: string | null; onSelect: (path: string) => void; pageScroll?: boolean }) {
  return <div role="tree" aria-label="Mounted filesystem" tabIndex={0} onKeyDown={treeKey}
    onFocus={(event) => {
      if (event.target === event.currentTarget) {
        const root = event.currentTarget;
        (root.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]') ?? root.querySelector<HTMLElement>('[role="treeitem"]'))?.focus();
      }
    }} className={`min-w-0 focus-visible:ring-2 focus-visible:ring-sky-400 ${pageScroll ? "overflow-x-clip" : "min-h-0 flex-1 overflow-auto"}`}>
    <Directory path="" depth={0} selected={selected} onSelect={onSelect} />
  </div>;
}
