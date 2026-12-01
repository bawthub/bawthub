/**
 * TASK-1380: the archive control in the task popup's header, in the focus
 * chip's place (the focus chip shows nothing for finished work, and only
 * finished work can be archived). Pure state, so the popup and its tests agree
 * on what each task shows.
 */

import { isArchivable } from "@/lib/taskArchive";

export type ArchiveChipState =
  /** Open work, or an unarchived task the viewer can't change: nothing. */
  | { kind: "none" }
  /** A finished task: a button that sends PATCH {archived: to}. */
  | { kind: "toggle"; to: boolean }
  /** An archived task in a read-only view: an "Archived" label. */
  | { kind: "archived" };

export function archiveChipState(status: string, archivedAt: string | null | undefined, editable: boolean): ArchiveChipState {
  if (!isArchivable(status)) return { kind: "none" };
  const archived = archivedAt != null;
  if (editable) return { kind: "toggle", to: !archived };
  return archived ? { kind: "archived" } : { kind: "none" };
}
