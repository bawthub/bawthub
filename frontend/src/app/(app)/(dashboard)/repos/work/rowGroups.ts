/** A board row in the shape the workspace's file rail and its actions already use (TASK-3722). */
import type { WorkRow } from "@/lib/repoWork";
import { provenBotIds } from "../workspace/botOwnership";
import type { WorkspaceFileAttribution, WorkspaceGroup } from "@/lib/repoWorkspace";

/**
 * The row's own edits as one group. Its kind decides which action it offers,
 * so an unproven owner can never turn into a commit request.
 */
export function rowGroup(row: WorkRow, fileKeys: string[], attributionByKey: Record<string, WorkspaceFileAttribution>): WorkspaceGroup {
  // The row's bots include commit authors; the group is about these files, so it names who edited them.
  const editors = [...new Set(fileKeys.flatMap((key) => provenBotIds(attributionByKey[key])))].sort();
  const botIds = editors.length ? editors : row.bots;
  const repoIds = [...new Set(fileKeys.map((key) => key.slice(0, key.indexOf("\u0000"))))];
  const base = { id: `work:${row.id}`, fileKeys, repoIds };
  if (row.ownership === "shared") return { ...base, kind: "shared", title: "Shared edits", botIds };
  if (row.ownership === "none") return { ...base, kind: "unattributed", title: "No owner found" };
  if (row.ownership !== "known") return { ...base, kind: "unchecked", title: "Owner not checked" };
  return row.task
    ? { ...base, kind: "task", title: row.task.shortId, taskIds: row.task.id ? [row.task.id] : [], botIds }
    : { ...base, kind: "bot", title: botIds[0], botIds };
}

/** Existing groups narrowed to some files; empty ones drop out. */
export function limitGroups(groups: readonly WorkspaceGroup[], fileKeys: readonly string[]): WorkspaceGroup[] {
  const wanted = new Set(fileKeys);
  return groups.flatMap((group) => {
    const kept = group.fileKeys.filter((key) => wanted.has(key));
    return kept.length ? [{ ...group, fileKeys: kept, repoIds: [...new Set(kept.map((key) => key.slice(0, key.indexOf("\u0000"))))] }] : [];
  });
}
