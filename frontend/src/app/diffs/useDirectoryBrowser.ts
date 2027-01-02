"use client";

import { useMemo, useState } from "react";
import type { DiffDocumentEntry } from "./document";
import { diskKey, folderChain, parentFolder, type DiskRef } from "./fileTreeApi";

export type RepoPlace = DiskRef;
/** The diffs of one changed file: usually one, more when staged and unstaged or saved by several turns. */
export type ChangedFile = { place: RepoPlace; entries: DiffDocumentEntry[] };

export type DirectoryIndex = {
  /** Repositories in document order. */
  repos: Array<{ repoId: string | null; label: string }>;
  files: Map<string, ChangedFile>;
  /** How many changed files each folder holds, at any depth. */
  inside: Map<string, number>;
};

export function indexChangedFiles(entries: readonly DiffDocumentEntry[]): DirectoryIndex {
  const repos = new Map<string | null, string>();
  const files = new Map<string, ChangedFile>();
  const inside = new Map<string, number>();
  for (const entry of entries) {
    if (!entry.disk) continue;
    if (!repos.has(entry.disk.repoId)) repos.set(entry.disk.repoId, entry.repoLabel);
    const key = diskKey(entry.disk);
    const known = files.get(key);
    if (known) { known.entries.push(entry); continue; }
    files.set(key, { place: entry.disk, entries: [entry] });
    for (const path of folderChain(parentFolder(entry.disk.path))) {
      const folder = diskKey({ repoId: entry.disk.repoId, path });
      inside.set(folder, (inside.get(folder) ?? 0) + 1);
    }
  }
  return { repos: [...repos].map(([repoId, label]) => ({ repoId, label })), files, inside };
}

const NONE: ReadonlySet<string> = new Set();
const keysAbove = (folder: RepoPlace) => folderChain(folder.path).map((path) => diskKey({ repoId: folder.repoId, path }));
const changed = (set: ReadonlySet<string>, add: readonly string[], remove: readonly string[] = []) => {
  const next = new Set(set);
  add.forEach((key) => next.add(key));
  remove.forEach((key) => next.delete(key));
  return next;
};

export type DirectoryBrowser = ReturnType<typeof useDirectoryBrowser>;

/**
 * What the file list shows of the disk: which tab, which folders are open and
 * the unchanged file being read. The tree follows the file being read in the
 * document until the reader works in the tree, and again once they are back in
 * the document. Folders the reader opened stay open; ones it opened to follow close.
 */
export function useDirectoryBrowser(entries: readonly DiffDocumentEntry[], activeId: string | null) {
  const index = useMemo(() => indexChangedFiles(entries), [entries]);
  const [tab, setTab] = useState<"changed" | "disk">("changed");
  const [query, setQueryText] = useState("");
  const [opened, setOpened] = useState(NONE);
  const [closed, setClosed] = useState(NONE);
  const [closedMatches, setClosedMatches] = useState(NONE);
  const [target, setTarget] = useState<RepoPlace | null>(null);
  const [preview, setPreview] = useState<RepoPlace | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [followedId, setFollowedId] = useState(activeId);

  const follow = () => {
    setFollowedId(activeId);
    setClosed(NONE);
    setTarget(null);
    setBrowsing(false);
  };
  // Scrolling the document moves the tree along, unless the reader is busy in it.
  if (followedId !== activeId && !browsing && !query) follow();

  const placeOf = (id: string | null) => entries.find((entry) => entry.id === id)?.disk ?? null;
  const active = placeOf(activeId);
  const followed = placeOf(followedId) ?? active;
  const followedFolder = followed && { repoId: followed.repoId, path: parentFolder(followed.path) };
  const automatic = new Set(followedFolder ? keysAbove(followedFolder) : []);

  const setQuery = (text: string) => {
    setQueryText(text);
    setClosedMatches(NONE);
  };
  const shown = preview ?? active;

  return {
    index,
    available: entries.length > 0,
    tab,
    showTab: (next: "changed" | "disk") => {
      setTab(next);
      setQuery("");
      if (next === "disk") follow();
    },
    query,
    setQuery,
    /** The folder asked for by name, until the reader moves on. */
    target,
    followed,
    preview,
    selected: shown && diskKey(shown),
    seek: target ? diskKey(target) : browsing || !shown ? null : diskKey(shown),
    folders: {
      isOpen: (folder: DiskRef) => {
        const key = diskKey(folder);
        return query ? !closedMatches.has(key) : !closed.has(key) && (opened.has(key) || automatic.has(key));
      },
      setOpen: (folder: DiskRef, open: boolean) => {
        const key = diskKey(folder);
        setBrowsing(true);
        if (query) setClosedMatches((set) => open ? changed(set, [], [key]) : changed(set, [key]));
        else {
          setOpened((set) => open ? changed(set, [key]) : changed(set, [], [key]));
          setClosed((set) => open ? changed(set, [], [key]) : changed(set, [key]));
        }
      },
    },
    openFolder: (folder: RepoPlace) => {
      const keys = keysAbove(folder);
      follow();
      setTab("disk");
      setQuery("");
      setOpened((set) => changed(set, keys));
      setTarget(folder);
      setBrowsing(true);
    },
    openFile: (file: RepoPlace) => setPreview(file),
    closeFile: () => { setPreview(null); follow(); },
    /** A changed file was picked: the document moves there and the tree with it. */
    showChange: () => { setPreview(null); setTarget(null); setBrowsing(false); },
    /** The reader is working in the tree (true) or back in the document. */
    setBrowsing,
  };
}
