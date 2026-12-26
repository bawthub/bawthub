import type { WorkspaceFile, WorkspaceGroup } from "@/lib/repoWorkspace";

/**
 * Selected keys still present and writable. Returns the same Set when nothing
 * was pruned, so callers can compare by identity.
 */
export function liveSelection(selected: Set<string>, filesByKey: Record<string, WorkspaceFile>): Set<string> {
  const live = new Set([...selected].filter((key) => filesByKey[key] && !filesByKey[key].readOnly));
  return live.size === selected.size ? selected : live;
}

/** Groups owning at least one selected file, from the full (unfiltered) group list. */
export function involvedGroups(groups: WorkspaceGroup[], selected: Set<string>): WorkspaceGroup[] {
  return groups.filter((group) => group.fileKeys.some((key) => selected.has(key)));
}
