/**
 * TASK-1543: change a task's images by naming what to add or remove.
 *
 * Sending the whole `imageUrls` list replaces whatever the server holds with
 * what this tab read earlier, so an image another tab or bot added in between
 * is lost. `imageUrlsAdd` / `imageUrlsRemove` are applied by the server under
 * the row lock (server/lib/taskImageEdits.ts), so concurrent edits all land.
 */

import type { ImageLabelChange } from "@/lib/taskImageLabels";

export interface TaskImageEdit {
  add?: readonly string[];
  remove?: readonly string[];
  /** TASK-2494: role/caption changes per image (applied after add/remove). */
  labels?: Readonly<Record<string, ImageLabelChange>>;
  /** TASK-2494: move the current results not relabeled as results here to History. */
  replaceResults?: boolean;
}

export interface TaskImageEditPatch {
  imageUrlsAdd?: string[];
  imageUrlsRemove?: string[];
  imageLabelsSet?: Record<string, ImageLabelChange>;
  replaceResults?: boolean;
}

/** PATCH fields for an edit; empty when it changes nothing. */
export function taskImageEditPatch(edit: TaskImageEdit): TaskImageEditPatch {
  const patch: TaskImageEditPatch = {};
  if (edit.add?.length) patch.imageUrlsAdd = [...edit.add];
  if (edit.remove?.length) patch.imageUrlsRemove = [...edit.remove];
  if (edit.labels && Object.keys(edit.labels).length > 0) patch.imageLabelsSet = { ...edit.labels };
  if (edit.replaceResults) patch.replaceResults = true;
  return patch;
}

/** The list this tab expects after the edit, for optimistic display. Mirrors the server's rule. */
export function applyTaskImageEdit(current: readonly string[], edit: TaskImageEdit): string[] {
  const remove = new Set(edit.remove ?? []);
  const next = current.filter((u) => !remove.has(u));
  for (const url of edit.add ?? []) if (!next.includes(url)) next.push(url);
  return next;
}
