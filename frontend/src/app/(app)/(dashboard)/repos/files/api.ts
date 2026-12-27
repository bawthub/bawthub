import { failureShownByCaller } from "@/lib/backgroundRequest";

export type FileTreeEntry = { name: string; path: string; kind: "directory" | "file" | "symlink" | "other" };
export type FileTreePage = {
  path: string; entries: FileTreeEntry[]; limit: number; truncated: boolean;
  nextOffset: number | null; limitReached: boolean;
};

export async function fetchDirectory(path: string, offset: number, signal: AbortSignal): Promise<FileTreePage> {
  const response = await fetch(`/api/repos/files/tree?${new URLSearchParams({ path, offset: String(offset) })}`, failureShownByCaller({ signal, cache: "no-store" }));
  if (!response.ok) throw new Error("Directory is unreadable or no longer available inside the mounted root.");
  return response.json();
}
