/**
 * Source-neutral model for the continuous diff document (TASK-914).
 *
 * Source adapters (chat snapshots, live workspace) turn their own rows into
 * ordered `DiffDocumentEntry` descriptors. The viewer only ever sees these.
 * Pure module — no React, no fetch.
 */
import type { DiffOwnership } from "./attribution";
import type { FileDiffContent } from "./types";

export type DiffSource =
  | {
      kind: "snapshot";
      turnId: string;
      snapshotVersion: string | null;
      capturedAt: string | null;
    }
  | {
      kind: "workspace";
      repoId: string;
      staged: boolean;
      untracked: boolean;
    }
  | {
      /** TASK-1599: a task's committed change; `commit` null = net over its commits. */
      kind: "commit";
      repoId: string;
      taskRef: string;
      commit: string | null;
    };

/** How a section loads its before/after bytes. Built by source adapters. */
export type DiffContentHandle = {
  /** Must be disjoint across sources, repositories, staged sides and turns. */
  queryKey: readonly unknown[];
  fetch: (signal: AbortSignal) => Promise<FileDiffContent>;
  staleTime: number;
};

export interface DiffDocumentEntry {
  /** Opaque, stable across refreshes. Never derived from labels or bare paths. */
  id: string;
  repoKey: string;
  repoLabel: string;
  /** Absolute directory the path is relative to (host repo root), for the
   *  full-path header. Absent → the path is shown as repoLabel/path. */
  pathRoot?: string | null;
  path: string;
  oldPath: string | null;
  /** Where the file sits in a tracked repository, so its folders can be opened. Absent: not in one. */
  disk?: { repoId: string | null; path: string } | null;
  changeKind: string;
  /** null = unknown; unknown counts stay unknown in totals. */
  additions: number | null;
  deletions: number | null;
  source: DiffSource;
  /** Honest provenance label: "Saved turn snapshot", "Live unstaged", … */
  sourceLabel: string;
  /** Extra status (commit state, ignored, scratch) — optional. */
  statusLabel?: string | null;
  /** Distinguishes repeated snapshots of the same repo/path. */
  snapshotLabel?: string | null;
  /** Navigator grouping (repository, optionally scoped by section). */
  groupKey: string;
  groupLabel: string;
  hasContent: boolean;
  binary: boolean;
  truncated: boolean;
  ownership?: DiffOwnership;
  /** null when no bytes were captured (binary / content-less rows). */
  content: DiffContentHandle | null;
}

export function diffEntryId(kind: DiffSource["kind"], parts: Array<string | null | undefined>): string {
  return [kind, ...parts.map((part) => encodeURIComponent(part ?? ""))].join("|");
}

export function splitDiffPath(path: string): { directory: string; basename: string } {
  const slash = path.lastIndexOf("/");
  return slash >= 0
    ? { directory: path.slice(0, slash + 1), basename: path.slice(slash + 1) }
    : { directory: "", basename: path };
}

const KIND_LABELS: Record<string, string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  renamed: "Renamed",
  untracked: "Untracked",
};

export function changeKindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? (kind ? kind[0].toUpperCase() + kind.slice(1) : "Changed");
}

export type DiffDocumentTotals = {
  files: number;
  additions: number;
  deletions: number;
  /** Entries whose +/- counts are unknown; totals exclude them. */
  unknownCounts: number;
};

export function documentTotals(entries: readonly DiffDocumentEntry[]): DiffDocumentTotals {
  let additions = 0;
  let deletions = 0;
  let unknownCounts = 0;
  for (const entry of entries) {
    if (entry.additions == null || entry.deletions == null) unknownCounts += 1;
    additions += entry.additions ?? 0;
    deletions += entry.deletions ?? 0;
  }
  // Staged and unstaged parts of one file are separate entries but one file.
  const files = new Set(entries.map((entry) => `${entry.repoKey}\0${entry.path}`)).size;
  return { files, additions, deletions, unknownCounts };
}

export type DiffEntryGroup = {
  key: string;
  label: string;
  items: Array<{ entry: DiffDocumentEntry; index: number }>;
};

/** Group in document order; a group appears where its first entry does. */
export function groupDiffEntries(entries: readonly DiffDocumentEntry[]): DiffEntryGroup[] {
  const groups = new Map<string, DiffEntryGroup>();
  entries.forEach((entry, index) => {
    const group = groups.get(entry.groupKey) ?? { key: entry.groupKey, label: entry.groupLabel, items: [] };
    group.items.push({ entry, index });
    groups.set(entry.groupKey, group);
  });
  return [...groups.values()];
}

/** Navigator-only filter; never changes document content or action scope. */
export function filterDiffEntryGroups(groups: readonly DiffEntryGroup[], query: string): DiffEntryGroup[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...groups];
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter(({ entry }) =>
        [entry.path, entry.oldPath, entry.repoLabel, entry.snapshotLabel, group.label]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(needle)),
    }))
    .filter((group) => group.items.length > 0);
}

/**
 * When the anchored section disappears (committed, ignored, refreshed away),
 * keep the reader nearby: the next surviving entry in the previous order, else
 * the closest earlier one, else null.
 */
export function nearestSurvivingId(
  previousOrder: readonly string[],
  survivors: ReadonlySet<string>,
  id: string,
): string | null {
  if (survivors.has(id)) return id;
  const index = previousOrder.indexOf(id);
  if (index < 0) return null;
  for (let i = index + 1; i < previousOrder.length; i += 1) {
    if (survivors.has(previousOrder[i])) return previousOrder[i];
  }
  for (let i = index - 1; i >= 0; i -= 1) {
    if (survivors.has(previousOrder[i])) return previousOrder[i];
  }
  return null;
}

const HEADER_ESTIMATE_PX = 76;
const LINE_ESTIMATE_PX = 20;

/** Placeholder height for an unmounted section; corrected after measurement. */
export function estimateSectionHeight(entry: DiffDocumentEntry): number {
  if (!entry.content || entry.binary) return HEADER_ESTIMATE_PX + 56;
  const changed = (entry.additions ?? 0) + (entry.deletions ?? 0);
  // Large diffs collapse behind an explicit opt-in button.
  if (changed > LARGE_DIFF_CHANGED_LINES) return HEADER_ESTIMATE_PX + 80;
  const known = entry.additions != null && entry.deletions != null;
  const lines = known ? changed + 8 : 24;
  return HEADER_ESTIMATE_PX + Math.min(lines, 1200) * LINE_ESTIMATE_PX;
}

/** Explicit render safeguard shared by the single-file and document viewers. */
export const LARGE_DIFF_CHANGED_LINES = 4000;

/**
 * Structural signature of the rendered document (content handles excluded).
 * Hosts often rebuild entries on unrelated renders; equal signatures let the
 * viewer keep the previous array so sections stay memoized.
 */
export function documentSignature(entries: readonly DiffDocumentEntry[]): string {
  return JSON.stringify(entries.map((entry) => [
    entry.id,
    entry.path,
    entry.oldPath,
    entry.disk ?? null,
    entry.repoLabel,
    entry.changeKind,
    entry.additions,
    entry.deletions,
    entry.sourceLabel,
    entry.statusLabel ?? null,
    entry.snapshotLabel ?? null,
    entry.groupKey,
    entry.groupLabel,
    entry.hasContent,
    entry.binary,
    entry.truncated,
    entry.content ? entry.content.queryKey : null,
    entry.ownership ?? null,
  ]));
}
