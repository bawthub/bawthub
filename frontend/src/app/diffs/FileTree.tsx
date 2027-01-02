"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, File, Folder, FolderGit2, FolderOpen, Link } from "lucide-react";
import FileTypeIcon from "@/app/_components/FileTypeIcon";
import { MiddleEllipsis } from "@/app/_components/MiddleEllipsis";
import { busyClick } from "@/lib/pressFeedback";
import { diskKey, directoryQuery, type DiskRef, type FileTreeEntry } from "./fileTreeApi";

/**
 * The one tree of files on disk: the Files page (one mounted folder) and the
 * diff viewer's Directory tab (one root per repository). A folder is listed
 * when it opens, a page at a time.
 */
export type FileTreeRoot = { repoId: string | null; label: string; path?: string };

export interface FileTreeProps {
  /** `diskKey` of the open file. */
  selected: string | null;
  onSelect: (path: string, repoId: string | null) => void;
  /** The tree scrolls with what is around it instead of in its own box (phones, TASK-2500). */
  pageScroll?: boolean;
  label?: string;
  /** A row per repository, with its folders inside. Absent: the mounted folder's contents. */
  roots?: readonly FileTreeRoot[];
  /** Which folders are open, when the caller keeps track. */
  folders?: { isOpen: (folder: DiskRef) => boolean; setOpen: (folder: DiskRef, open: boolean) => void };
  /** `diskKey` of a row to bring into view, loading further pages of its folder if needed. */
  seek?: string | null;
  /** `diskKey` of the folder the reader asked for: marked, focused and shown with its contents. */
  picked?: string | null;
  /** Show only these listings, per repository, instead of reading the disk. */
  listings?: ReadonlyMap<string | null, ReadonlyMap<string, FileTreeEntry[]>>;
  /** Shown at the end of a row, with words for its tooltip. */
  detail?: (node: DiskRef, directory: boolean, open: boolean) => { end?: ReactNode; hint?: string } | null;
}

type Tree = Omit<FileTreeProps, "folders" | "pageScroll" | "label"> & { folders: NonNullable<FileTreeProps["folders"]> };

function Rows({ tree, folder, depth, entries }: { tree: Tree; folder: DiskRef; depth: number; entries: readonly FileTreeEntry[] }) {
  const listings = tree.listings?.get(folder.repoId);
  return entries.map((entry) => {
    let end = entry;
    const names = [entry.name];
    // A filtered branch with no siblings is one path, not a stack of empty rows.
    while (end.kind === "directory") {
      const children = listings?.get(end.path);
      if (children?.length !== 1 || children[0].kind !== "directory" || !children[0].path.startsWith(`${end.path}/`)) break;
      end = children[0];
      names.push(end.name);
    }
    return <Row key={entry.path} tree={tree} node={{ repoId: folder.repoId, path: end.path }} name={names.join("/")} kind={end.kind} depth={depth} />;
  });
}

function Directory({ tree, folder, depth }: { tree: Tree; folder: DiskRef; depth: number }) {
  const query = useInfiniteQuery(directoryQuery(folder));
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  const entries = [...new Map((query.data?.pages.flatMap((p) => p.entries) ?? []).map((entry) => [entry.path, entry])).values()];
  // A row further down a long folder: keep reading until it is listed.
  const prefix = diskKey({ ...folder, path: folder.path ? `${folder.path}/` : "" });
  const inside = tree.seek?.startsWith(prefix) ? tree.seek.slice(prefix.length).split("/")[0] : "";
  const wanted = Boolean(inside) && hasNextPage && !entries.some((entry) => entry.name === inside);
  useEffect(() => {
    if (wanted && !isFetchingNextPage) void fetchNextPage();
  }, [wanted, isFetchingNextPage, fetchNextPage]);
  const remaining = query.data?.pages.at(-1)?.remaining;
  return <ul role="group">
    <Rows tree={tree} folder={folder} depth={depth} entries={entries} />
    {query.isPending && <li role="none" className="p-3 text-body text-white/50">Loading directory…</li>}
    {query.isError && <li role="none" className="p-3 text-body text-rose-200">{query.error.message}
      <button type="button" className="min-h-11 px-2 underline" onClick={(event) => busyClick(event, () => query.refetch())}>Retry</button>
    </li>}
    {hasNextPage && <li role="none"><button type="button" disabled={isFetchingNextPage}
      className="min-h-11 px-3 text-body text-sky-200 hover:underline focus-visible:ring-2 focus-visible:ring-sky-400"
      onClick={() => void fetchNextPage()}>{remaining ? `Show ${Math.min(remaining, 500)} more${remaining > 500 ? ` of ${remaining} left` : ""}` : "Show more"}</button></li>}
    {query.data?.pages.at(-1)?.limitReached && <li role="none" className="p-3 text-body text-amber-200">Listing limit reached; further entries are omitted.</li>}
    {query.data?.pages[0]?.entries.length === 0 && <li role="none" className="p-3 text-body text-white/50">Empty directory.</li>}
  </ul>;
}

/** Scroll the list around `row` only when the row is out of sight. A picked folder lands high, with its contents under it. */
function bringIntoView(row: HTMLElement, high: boolean) {
  const line = row.firstElementChild as HTMLElement;
  const list = row.closest<HTMLElement>("[data-diff-file-list]");
  if (!list) return;
  const top = line.getBoundingClientRect().top - list.getBoundingClientRect().top;
  if (!high && top >= 0 && top + line.offsetHeight <= list.clientHeight) return;
  list.scrollTop += top - Math.round(list.clientHeight * (high ? 0.24 : 0.4));
}

function Row({ tree, node, name, kind, depth }: { tree: Tree; node: DiskRef; name: string; kind: FileTreeEntry["kind"]; depth: number }) {
  const ref = useRef<HTMLLIElement>(null);
  const key = diskKey(node);
  const directory = kind === "directory";
  const supported = directory || kind === "file";
  const open = directory && tree.folders.isOpen(node);
  const selected = tree.selected === key;
  const picked = tree.picked === key;
  const sought = tree.seek === key;
  const repo = Boolean(tree.roots);
  const root = repo && depth === 0;
  const detail = tree.detail?.(node, directory, open);
  const Chevron = open ? ChevronDown : ChevronRight;
  const Icon = root ? FolderGit2 : directory ? (repo && open ? FolderOpen : Folder) : kind === "symlink" ? Link : File;

  useEffect(() => {
    if (!sought || !ref.current) return;
    bringIntoView(ref.current, picked);
    if (picked) ref.current.focus({ preventScroll: true });
  }, [sought, picked]);

  const listing = tree.listings?.get(node.repoId)?.get(node.path);
  return <li ref={ref} role="treeitem" tabIndex={-1} aria-label={name} aria-level={depth + 1}
    aria-expanded={directory ? open : undefined} aria-selected={selected} aria-disabled={!supported}
    className="min-w-0 outline-none"
    onClick={(event) => {
      event.stopPropagation();
      if ((event.target as HTMLElement).closest("button")) return;
      event.currentTarget.focus({ preventScroll: true });
      if (directory) tree.folders.setOpen(node, !open); else if (supported) tree.onSelect(node.path, node.repoId);
    }}>
    <div style={{ paddingLeft: 12 + Math.min(depth, 12) * 6 }} title={`${node.path || name}${detail?.hint ? ` · ${detail.hint}` : ""}`}
      className={`relative flex min-w-0 cursor-pointer items-center gap-2 pr-3 text-body [li:focus-visible>&]:ring-2 [li:focus-visible>&]:ring-inset [li:focus-visible>&]:ring-sky-400 ${
        repo ? "min-h-11 py-1.5 pointer-fine:min-h-8 pointer-fine:py-1" : "min-h-11 py-2"} ${root ? "bg-white/[0.03] font-semibold" : ""} ${
        selected ? "bg-sky-400/10 text-sky-100 shadow-[inset_3px_0_0_var(--color-sky-400)]"
          : picked ? "bg-sky-400/10 text-sky-100 shadow-[inset_3px_0_0_var(--color-sky-300)]" : `hover:bg-sky-300/5 ${repo && directory ? "text-sky-100/85" : "text-white/75"}`}`}>
      {repo && Array.from({ length: Math.min(depth, 12) }, (_, level) =>
        <span key={level} aria-hidden style={{ left: 15 + level * 6 }} className="absolute inset-y-0 w-px bg-slate-500/30" />)}
      {directory ? <Chevron aria-hidden className="h-4 w-4 shrink-0" /> : <span className="w-4 shrink-0" />}
      {repo && kind === "file" ? <FileTypeIcon path={node.path} className="h-4 w-4 shrink-0" /> : <Icon aria-hidden className="h-4 w-4 shrink-0 text-sky-200/60" />}
      <MiddleEllipsis text={name} className={repo && !root ? "font-mono" : ""} />
      {!supported && <span className="ml-auto shrink-0 text-caption text-white/45">{kind}</span>}
      {detail?.end && <span className="ml-auto shrink-0 font-sans font-normal">{detail.end}</span>}
    </div>
    {open && (tree.listings
      ? <ul role="group"><Rows tree={tree} folder={node} depth={depth + 1} entries={listing ?? []} /></ul>
      : <Directory tree={tree} folder={node} depth={depth + 1} />)}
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

const MOUNTED: DiskRef = { repoId: null, path: "" };

export default function FileTree({ pageScroll = false, label = "Mounted filesystem", folders, ...rest }: FileTreeProps) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const tree: Tree = { ...rest, folders: folders ?? {
    isOpen: (folder) => opened.has(diskKey(folder)),
    setOpen: (folder, open) => setOpened((current) => {
      const next = new Set(current);
      if (open) next.add(diskKey(folder)); else next.delete(diskKey(folder));
      return next;
    }),
  } };
  return <div role="tree" aria-label={label} tabIndex={0} onKeyDown={treeKey}
    onFocus={(event) => {
      if (event.target === event.currentTarget) {
        const root = event.currentTarget;
        (root.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]') ?? root.querySelector<HTMLElement>('[role="treeitem"]'))?.focus();
      }
    }} className={`min-w-0 focus-visible:ring-2 focus-visible:ring-sky-400 ${pageScroll ? "overflow-x-clip" : "min-h-0 flex-1 overflow-auto"}`}>
    {rest.roots
      ? <ul role="none">{rest.roots.map((root) => <Row key={diskKey({ repoId: root.repoId, path: root.path ?? "" })} tree={tree} node={{ repoId: root.repoId, path: root.path ?? "" }} name={root.label} kind="directory" depth={0} />)}</ul>
      : <Directory tree={tree} folder={MOUNTED} depth={0} />}
  </div>;
}
