"use client";

import { useEffect, useMemo, useState, type RefObject } from "react";
import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { ArrowUp } from "lucide-react";
import { MiddleEllipsis } from "@/app/_components/MiddleEllipsis";
import { trackedReposQuery } from "@/app/trackedRepos";
import { busyClick } from "@/lib/pressFeedback";
import FileFilter from "./FileFilter";
import FileTree from "./FileTree";
import { diskKey, directoryQuery, fileSearchQuery, listingsOf, NotOnDiskError, parentFolder, type DiskRef, type FileTreeEntry } from "./fileTreeApi";
import type { ChangedFile, DirectoryBrowser, RepoPlace } from "./useDirectoryBrowser";

const FILTER_PAUSE_MS = 200;

/** The text once typing pauses; emptied at once. */
function useSettled(text: string) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), FILTER_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return text && settled;
}

function ChangeCounts({ file }: { file: ChangedFile }) {
  if (file.entries.some((entry) => entry.additions == null || entry.deletions == null)) {
    return <span className="text-caption text-white/40">± ?<span className="sr-only"> line counts unknown</span></span>;
  }
  const additions = file.entries.reduce((sum, entry) => sum + entry.additions!, 0);
  const deletions = file.entries.reduce((sum, entry) => sum + entry.deletions!, 0);
  return (
    <span className="flex gap-1 text-caption tabular-nums">
      {additions > 0 && <span className="text-emerald-300">+{additions}</span>}
      {deletions > 0 && <span className="text-rose-300">−{deletions}</span>}
      <span className="sr-only">{additions} additions, {deletions} deletions</span>
    </span>
  );
}

/** Changed files the tree can't show where the reader is, since they or their folder are gone. */
function useMissing(browser: DirectoryBrowser): ChangedFile[] {
  const { target, followed, index } = browser;
  const parent = followed && { repoId: followed.repoId, path: parentFolder(followed.path) };
  const place = target ?? parent;
  const listing = useInfiniteQuery({ ...directoryQuery(place ?? { repoId: null, path: "" }), enabled: place != null });
  if (!place) return [];
  const gone = listing.error instanceof NotOnDiskError;
  if (target) {
    if (!gone) return [];
    const prefix = diskKey({ repoId: target.repoId, path: target.path ? `${target.path}/` : "" });
    return [...index.files].filter(([key]) => key.startsWith(prefix)).map(([, file]) => file);
  }
  const file = index.files.get(diskKey(followed!));
  const listed = listing.data?.pages.some((page) => page.entries.some((entry) => entry.path === followed!.path));
  return file && (gone || (listing.data && !listing.hasNextPage && !listed)) ? [file] : [];
}

/** The Directory tab: the changed files' repositories as they are on disk, with the changes marked. */
export default function DirectoryPane({ browser, activeId, commits, searchRef, onShowChange, onOpenFile }: {
  browser: DirectoryBrowser;
  activeId: string | null;
  /** Every change comes from a commit. */
  commits: boolean;
  searchRef?: RefObject<HTMLInputElement | null>;
  onShowChange: (id: string) => void;
  onOpenFile: (file: RepoPlace) => void;
}) {
  const { index, query, target, followed } = browser;
  const { data: tracked } = useQuery(trackedReposQuery);
  const repos = useMemo(() => index.repos.flatMap(({ repoId, label }) => repoId === null ? [] : [{
    repoId, label: tracked?.find((known) => known.id === repoId)?.name ?? label,
  }]), [index, tracked]);
  const folder = target ?? (followed && { repoId: followed.repoId, path: parentFolder(followed.path) });
  const mounted = folder?.repoId === null;
  const roots = mounted ? [{ repoId: null, label: folder.path || "Mounted files", path: folder.path }] : repos.map((repo) =>
    repo.repoId === folder?.repoId && folder.path ? { ...repo, label: folder.path, path: folder.path } : repo);

  const text = useSettled(query.trim());
  const searches = useQueries({ queries: mounted ? [] : repos.map((repo) => fileSearchQuery(repo.repoId, text)) });
  const local = useInfiniteQuery({ ...directoryQuery(folder ?? { repoId: null, path: "" }), enabled: mounted && Boolean(text) });
  const localMatches = mounted ? (local.data?.pages.flatMap((page) => page.entries) ?? []).filter((entry) =>
    entry.name.toLowerCase().includes(text.toLowerCase())) : [];
  const missing = useMissing(browser);
  const failed = mounted ? local.isError : searches.some((search) => search.isError);
  const total = mounted ? localMatches.length : searches.reduce((sum, search) => sum + (search.data?.total ?? 0), 0);
  const shown = mounted ? localMatches.length : searches.reduce((sum, search) => sum + (search.data?.paths.length ?? 0), 0);
  const found = new Map(repos.map((repo, at) => [repo.repoId, searches[at]?.data?.paths ?? []]));
  const searching = Boolean(query.trim()) && (!text || (mounted ? local.isPending : searches.some((search) => search.isPending)));
  const filteredRoots = mounted ? roots : repos.filter((root) => found.get(root.repoId)?.length);
  const listings: ReadonlyMap<string | null, ReadonlyMap<string, FileTreeEntry[]>> = mounted && folder
    ? new Map([[null, new Map([[folder.path, localMatches]])]])
    : new Map([...found].map(([repoId, paths]) => [repoId, listingsOf(paths)]));

  const showChange = (file: ChangedFile) =>
    onShowChange((file.entries.find((entry) => entry.id === activeId) ?? file.entries[0]).id);
  const pause = () => browser.setBrowsing(true);
  const targetLabel = target && (target.path || roots.find((root) => root.repoId === target.repoId)?.label);

  return (
    <div className="flex h-full min-h-0 flex-col" onPointerDownCapture={pause} onWheelCapture={pause} onTouchStartCapture={pause} onKeyDownCapture={pause}>
      <p className="shrink-0 px-3 pt-2 text-caption text-white/60">On disk now · +/− from {commits ? "commits" : "these changes"}</p>
      <div className="flex shrink-0 items-center gap-1 border-b border-white/[0.08] p-2">
        <FileFilter value={query} onChange={browser.setQuery} inputRef={searchRef} label="Filter files on disk"
          placeholder={mounted ? "Filter this folder" : roots.length <= 1 ? "Filter files" : roots.length === 2 ? "Filter both repositories" : `Filter ${roots.length} repositories`} />
      </div>
      {!text && folder?.path && <button type="button" onClick={() => browser.openFolder({ ...folder, path: parentFolder(folder.path) })}
        className="flex min-h-11 shrink-0 items-center gap-2 px-3 text-caption text-sky-200 hover:bg-white/5 focus-visible:outline-sky-400">
        <ArrowUp aria-hidden className="size-3.5" /> Parent folder
      </button>}
      <div tabIndex={-1} data-diff-file-list className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none">
        {!roots.length && <p className="truncate p-3 text-caption text-white/65" title="The folder isn't available in the mounted files.">The folder isn't available in the mounted files.</p>}
        {!text && target && missing.length > 0 && (
          <MiddleEllipsis text={`${targetLabel} isn’t on disk now.`} className="block px-3 pt-2 text-caption text-rose-200" />
        )}
        {!text && missing.map((file) => (
          <button key={diskKey(file.place)} type="button" onClick={() => showChange(file)} title={file.place.path}
            className="flex min-h-11 w-full items-center gap-2 bg-rose-400/5 px-3 py-2 text-left text-caption text-rose-200 hover:bg-rose-400/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70">
            <MiddleEllipsis text={file.place.path.split("/").slice(-2).join("/")} className="flex-1" />
            <span className="shrink-0 whitespace-nowrap">{file.entries[0].changeKind === "deleted" ? "Deleted" : "Not on disk now"} · View diff</span>
            <ChangeCounts file={file} />
          </button>
        ))}
        {searching ? <p role="status" className="p-3 text-body text-white/50">Searching…</p>
          : text && failed ? <p role="alert" className="p-3 text-body text-rose-200">Files can’t be filtered right now.
            <button type="button" className="min-h-11 px-2 underline" onClick={(event) => busyClick(event, () => mounted ? local.refetch() : Promise.all(searches.filter((search) => search.isError).map((search) => search.refetch())))}>Retry</button></p> : null}
        {text && !searching && !failed && total === 0 && (
          <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-body text-white/55">
            <span className="[overflow-wrap:anywhere]">No files match “{query.trim()}”</span>
            <button type="button" onClick={() => browser.setQuery("")}
              className="min-h-11 rounded-md border border-white/15 px-3 text-body text-white/80 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">Clear filter</button>
          </div>
        )}
        {!searching && (!text || total > 0) && (
          <FileTree
            pageScroll
            label="Files on disk"
            roots={text ? filteredRoots : roots}
            listings={text ? listings : undefined}
            folders={browser.folders}
            selected={browser.selected}
            seek={text ? null : browser.seek}
            picked={target && diskKey(target)}
            onSelect={(path, repoId) => {
              const file = index.files.get(diskKey({ repoId, path }));
              if (file) showChange(file);
              else onOpenFile({ repoId, path });
            }}
            detail={(node: DiskRef, directory, open) => {
              const key = diskKey(node);
              if (directory) {
                const inside = index.inside.get(key);
                if (!inside) return null;
                return {
                  hint: `${inside} changed ${inside === 1 ? "file" : "files"}`,
                  end: !open && <span className="whitespace-nowrap text-caption text-sky-200/80"><span aria-hidden className="text-sky-300">• </span>{inside} changed</span>,
                };
              }
              const file = index.files.get(key);
              return file ? { hint: "Show its diff", end: <ChangeCounts file={file} /> } : { hint: "Read on disk" };
            }}
          />
        )}
        {text && !searching && total > shown && <p className="p-3 text-caption text-amber-200">First {shown} of {total} matches. Type more to narrow it down.</p>}
        {mounted && text && local.hasNextPage && <button type="button" className="min-h-11 px-3 text-caption text-sky-200 underline" disabled={local.isFetchingNextPage}
          onClick={(event) => busyClick(event, () => local.fetchNextPage())}>Filter more files in this folder</button>}
        {!mounted && text && !searching && repos.length > 0 && <p className="p-3 text-caption text-white/45">Files Git ignores aren’t searched.</p>}
      </div>
    </div>
  );
}
