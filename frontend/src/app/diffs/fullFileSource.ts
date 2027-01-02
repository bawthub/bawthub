import type { DiffDocumentEntry } from "./document";

export type FullFileContent =
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "binary" }
  | { kind: "unavailable"; reason: string };

export type FullFileSource = {
  key: string;
  path: string;
  label: string;
  load: (signal: AbortSignal) => Promise<FullFileContent>;
};

export async function fetchFullFile(url: string, signal: AbortSignal): Promise<FullFileContent> {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (response.status === 403) {
    const { error } = await response.json().catch(() => ({})) as { error?: string };
    return { kind: "unavailable", reason: error ?? "You can't open this file." };
  }
  if (!response.ok) return { kind: "unavailable", reason: response.status === 404
    ? "This file is missing or outside the available mount." : `File unavailable (${response.status}).` };
  const value = await response.json();
  if (value.kind === "text" || value.kind === "binary") return value;
  return { kind: "unavailable", reason: "Not a supported regular text file, or access is unavailable. Symlinks are not followed." };
}

export function filesystemFileSource(path: string): FullFileSource {
  return {
    key: `filesystem:${path}`, path, label: "Current filesystem · read-only",
    load: (signal) => fetchFullFile(`/api/repos/files/content?${new URLSearchParams({ path })}`, signal),
  };
}

/** A file as it is on disk in one repository right now. */
export function repoFileSource({ repoId, path }: { repoId: string | null; path: string }, label: string): FullFileSource {
  if (repoId == null) return { ...filesystemFileSource(path), label };
  return {
    key: `repo:${repoId}:${path}`, path, label,
    load: (signal) => fetchFullFile(`/api/repos/${encodeURIComponent(repoId)}/file?${new URLSearchParams({ file: path })}`, signal),
  };
}

/** Full captured sides only: never reconstruct from hunks or fall back to today's disk. */
export function diffFullFileSource(entry: DiffDocumentEntry): FullFileSource {
  const deleted = entry.changeKind === "deleted";
  const current = entry.source.kind === "workspace" && !entry.source.staged && !deleted;
  const version = entry.source.kind === "snapshot"
    ? [entry.source.snapshotVersion, entry.source.capturedAt].filter(Boolean).join(" · ")
    : entry.source.kind === "commit" ? entry.source.commit ?? entry.source.taskRef : null;
  const base = deleted && entry.source.kind === "workspace"
    ? entry.source.staged ? "HEAD version" : "Git index version" : entry.sourceLabel;
  const label = `${entry.repoLabel} · ${current ? "Current working tree · not a historical snapshot"
    : `${base}${version ? ` · ${version}` : ""} · ${deleted ? "before deletion" : "after version"}`}`;
  return {
    key: `full:${JSON.stringify([entry.id, entry.content?.queryKey])}`,
    path: deleted ? entry.oldPath ?? entry.path : entry.path, label,
    load: async (signal) => {
      if (entry.binary) return { kind: "binary" };
      if (current && entry.source.kind === "workspace") {
        return repoFileSource({ repoId: entry.source.repoId, path: entry.path }, label).load(signal);
      }
      if (!entry.content || !entry.hasContent) return { kind: "unavailable", reason: "No full-file bytes were captured for this version." };
      const diff = await entry.content.fetch(signal);
      if (diff.binary) return { kind: "binary" };
      const text = deleted ? diff.oldText : diff.newText;
      if (typeof text !== "string") return { kind: "unavailable", reason: "Full-file bytes for this version are unavailable." };
      return { kind: "text", text, truncated: entry.truncated || diff.truncated };
    },
  };
}
