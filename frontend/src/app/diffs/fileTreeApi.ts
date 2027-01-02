import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { failureShownByCaller } from "@/lib/backgroundRequest";

export type FileTreeEntry = { name: string; path: string; kind: "directory" | "file" | "symlink" | "other" };
export type FileTreePage = {
  path: string; entries: FileTreeEntry[]; limit: number; truncated: boolean;
  nextOffset: number | null; remaining?: number; limitReached: boolean;
};

/** A file or folder on disk: its path inside a repository, or inside the whole mounted folder (`repoId` null). */
export type DiskRef = { repoId: string | null; path: string };

/** One string per place on disk; a mounted path is its own key. */
export const diskKey = ({ repoId, path }: DiskRef): string => repoId == null ? path : `${repoId}\u0000${path}`;

export const parentFolder = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** A folder and every folder above it, outermost first, the root ("") included. */
export function folderChain(folder: string): string[] {
  if (!folder) return [""];
  const parts = folder.split("/");
  return ["", ...parts.map((_, index) => parts.slice(0, index + 1).join("/"))];
}

/** The folder or file isn't on disk, as opposed to a listing that failed. */
export class NotOnDiskError extends Error {}

const base = (repoId: string | null) => repoId == null ? "/api/repos/files" : `/api/repos/${encodeURIComponent(repoId)}/files`;

async function fetchDirectory({ repoId, path }: DiskRef, offset: number, signal: AbortSignal): Promise<FileTreePage> {
  const response = await fetch(`${base(repoId)}/tree?${new URLSearchParams({ path, offset: String(offset) })}`, failureShownByCaller({ signal, cache: "no-store" }));
  const words = "Directory is unreadable or no longer available inside the mounted root.";
  if (response.status === 404) throw new NotOnDiskError(words);
  if (!response.ok) throw new Error(words);
  return response.json();
}

export const directoryQuery = (folder: DiskRef) => infiniteQueryOptions({
  queryKey: ["repo-files-tree", folder.repoId, folder.path],
  initialPageParam: 0,
  queryFn: ({ signal, pageParam }) => fetchDirectory(folder, pageParam, signal),
  getNextPageParam: (last) => last.nextOffset ?? undefined,
  staleTime: 30_000, retry: false,
});

export type FileMatches = { paths: string[]; total: number };

export const fileSearchQuery = (repoId: string, text: string) => queryOptions({
  queryKey: ["repo-files-search", repoId, text],
  queryFn: async ({ signal }): Promise<FileMatches> => {
    const response = await fetch(`${base(repoId)}/search?${new URLSearchParams({ q: text })}`, failureShownByCaller({ signal, cache: "no-store" }));
    if (!response.ok) throw new Error("This repository's files can't be searched right now.");
    return response.json();
  },
  enabled: Boolean(text),
  placeholderData: keepPreviousData,
  staleTime: 30_000, retry: false,
});

/** Matching paths as folder listings, folders first, for a tree that shows only them. */
export function listingsOf(paths: readonly string[]): Map<string, FileTreeEntry[]> {
  const folders = new Map<string, Map<string, FileTreeEntry>>();
  const add = (path: string, kind: FileTreeEntry["kind"]) => {
    const parent = parentFolder(path);
    const listing = folders.get(parent) ?? new Map<string, FileTreeEntry>();
    if (!listing.has(path)) listing.set(path, { name: path.slice(parent ? parent.length + 1 : 0), path, kind });
    folders.set(parent, listing);
  };
  for (const path of paths) {
    for (const folder of folderChain(parentFolder(path)).slice(1)) add(folder, "directory");
    add(path, "file");
  }
  return new Map([...folders].map(([folder, listing]) => [folder, [...listing.values()]
    .sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name))]));
}
