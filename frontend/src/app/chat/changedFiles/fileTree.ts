import { buildPathTree, compactPathTree, type PathTreeNode } from "@/app/diffs/pathTree";
import type { ChangedFileEntry, ChangedFilesSummary } from "./types";

export type ChangedFileTreeLeaf = {
  path: string;
  entry: ChangedFileEntry;
};

export type ChangedFileGroup = {
  key: string;
  label: string;
  files: ChangedFileTreeLeaf[];
  tree: PathTreeNode<ChangedFileTreeLeaf>[];
  /** TASK-1275: resolved workspaces of this repo; empty for legacy rows. */
  workspaces: ChangedFileWorkspace[];
};

export type ChangedFileWorkspace = {
  workspaceId: string;
  kind: "canonical" | "isolated";
  branch: string | null;
  files: ChangedFileTreeLeaf[];
};

function normalizeSlashes(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
}

function cleanRelativePath(path: string): string {
  const parts = normalizeSlashes(path).split("/");
  const clean: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") clean.pop();
    else clean.push(part);
  }
  return clean.join("/");
}

function findRepoSegment(parts: string[], repoLabel?: string | null): number {
  const label = repoLabel?.trim().toLowerCase();
  if (!label) return -1;
  return parts.findIndex((part) => part.toLowerCase() === label);
}

/** Derive a compact display path without changing the persisted API path. */
export function displayPathForChangedFile(entry: ChangedFileEntry): string {
  if (resolvedIdentity(entry) && entry.repo_relative_path) return cleanRelativePath(entry.repo_relative_path);
  const normalized = normalizeSlashes(entry.path.trim());
  const isAbsolute = normalized.startsWith("/") || normalized.startsWith("~/") || /^[A-Za-z]:\//.test(normalized);
  if (!isAbsolute) return cleanRelativePath(normalized);

  const parts = normalized.split("/").filter(Boolean);
  const repoIndex = findRepoSegment(parts, entry.repo_label);
  if (repoIndex >= 0 && repoIndex < parts.length - 1) {
    return cleanRelativePath(parts.slice(repoIndex + 1).join("/"));
  }

  return parts.slice(-2).join("/") || entry.path;
}

/** TASK-1275: a resolved row's identity. Legacy/unresolved rows have none. */
export function resolvedIdentity(entry: ChangedFileEntry) {
  if (entry.identity_status !== "resolved" || !entry.workspace_repo_id || !entry.workspace_id) return null;
  return {
    repoId: entry.workspace_repo_id,
    workspaceId: entry.workspace_id,
    kind: entry.workspace_kind === "isolated" ? "isolated" as const : "canonical" as const,
  };
}

/** Repository label for a resolved row: the TrackedRepo name when the record
 *  carries it, else the canonical checkout's label. An isolated row's
 *  repo_label is its worktree directory, never the repository name. */
function repoGroupLabel(entry: ChangedFileEntry, identity: NonNullable<ReturnType<typeof resolvedIdentity>>): string {
  return entry.workspace_repo_name?.trim()
    || (identity.kind === "canonical" ? entry.repo_label?.trim() : "")
    || identity.repoId;
}

/** Short tag distinguishing a non-canonical workspace; null for canonical and legacy rows. */
export function workspaceTag(entry: ChangedFileEntry): string | null {
  const identity = resolvedIdentity(entry);
  if (!identity || identity.kind === "canonical") return null;
  return entry.git_branch ? `isolated · ${entry.git_branch}` : "isolated workspace";
}

/** Resolved rows group by TrackedRepo id, with workspaces nested inside the
 *  repo group (never a separate repository). Legacy rows keep label grouping. */
export function buildChangedFileGroups(files: ChangedFileEntry[]): ChangedFileGroup[] {
  type MutableGroup = { label: string; files: ChangedFileTreeLeaf[]; workspaces: Map<string, ChangedFileWorkspace> };
  const grouped = new Map<string, MutableGroup>();

  for (const entry of files) {
    const identity = resolvedIdentity(entry);
    const repoKey = entry.repo_key || "workspace";
    const label = identity ? repoGroupLabel(entry, identity) : entry.repo_label?.trim() || repoKey;
    const key = identity ? `repo:${identity.repoId}` : `${repoKey}::${label}`;
    const group: MutableGroup = grouped.get(key) ?? { label, files: [], workspaces: new Map() };
    // An isolated row only knows the repo id; a later named/canonical row upgrades it.
    if (identity && group.label === identity.repoId) group.label = label;
    const leaf = { path: displayPathForChangedFile(entry), entry };
    group.files.push(leaf);
    if (identity) {
      const workspace: ChangedFileWorkspace = group.workspaces.get(identity.workspaceId)
        ?? { workspaceId: identity.workspaceId, kind: identity.kind, branch: entry.git_branch ?? null, files: [] };
      workspace.files.push(leaf);
      group.workspaces.set(identity.workspaceId, workspace);
    }
    grouped.set(key, group);
  }

  return Array.from(grouped, ([key, group]) => ({
    key,
    label: group.label,
    files: group.files,
    tree: compactPathTree(buildPathTree(group.files)),
    workspaces: Array.from(group.workspaces.values()),
  }));
}

/** Upper bound on turns carried in a scoped Repos link (matches the page's cap). */
export const MAX_REPOS_SCOPE_TURNS = 50;

/**
 * TASK-1599: a turn or conversation card opens Repos scoped to its own turns
 * (saved snapshots), not the live worktree. Rows without a turn keep the old
 * single-repo deep link.
 */
export function buildReposHref(summary: ChangedFilesSummary): string {
  const turnIds = [...new Set([
    ...(summary.turn_ids ?? []),
    ...(summary.turn_ids?.length ? [] : [summary.turn_id]),
  ].filter(Boolean))];
  if (turnIds.length) {
    const params = new URLSearchParams({ scope: "turn" });
    // Newest turns matter most when a long conversation exceeds the cap.
    for (const turnId of turnIds.slice(-MAX_REPOS_SCOPE_TURNS)) params.append("turn", turnId);
    return `/repos?${params.toString()}`;
  }

  const groups = buildChangedFileGroups(summary.files);
  if (groups.length !== 1) return "/repos";

  const group = groups[0];
  const preferred = group.files.find((file) => file.entry.has_content) ?? group.files[0];
  if (!preferred) return "/repos";

  const params = new URLSearchParams({
    repo: group.label,
    file: preferred.path,
  });
  return `/repos?${params.toString()}`;
}
