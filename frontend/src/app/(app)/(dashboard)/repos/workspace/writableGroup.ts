import type { WorkspaceFile, WorkspaceGroup } from "@/lib/repoWorkspace";

/**
 * The part of a group a commit action may cover (TASK-1837). Worktree files
 * are read-only, so a group mixing them with tracked-repo files keeps its
 * action for the writable files only; an all-read-only group has none.
 */
export function writableGroup(
  group: WorkspaceGroup,
  filesByKey: Record<string, WorkspaceFile>,
): { group: WorkspaceGroup; files: WorkspaceFile[] } | null {
  const fileKeys = group.fileKeys.filter((key) => filesByKey[key] && !filesByKey[key].readOnly);
  if (fileKeys.length === 0) return null;
  if (fileKeys.length === group.fileKeys.length) {
    return { group, files: fileKeys.map((key) => filesByKey[key]) };
  }
  const files = fileKeys.map((key) => filesByKey[key]);
  return {
    group: { ...group, fileKeys, repoIds: [...new Set(files.map((file) => file.repoId))] },
    files,
  };
}
