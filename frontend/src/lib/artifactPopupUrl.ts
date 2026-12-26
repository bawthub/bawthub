/**
 * URL state for the shared Playground popup (TASK-4144).
 *
 * While an item is open over a page, that page's URL carries `?pgItem=<id>`,
 * so Back closes it and a reload reopens it. It is its own parameter because
 * `?open=` belongs to the Playground page. The task popup has `?taskModal=`;
 * with both present, the later one in the query is the one on top.
 */
import { isArtifactId } from "./playgroundPath";

export const ARTIFACT_POPUP_PARAM = "pgItem";
/** The task popup's parameter; see app/tasks/taskModalUrl.ts. */
const TASK_POPUP_PARAM = "taskModal";

/** The item open in the popup, or null. */
export function readArtifactPopup(search: string): string | null {
  const id = new URLSearchParams(search).get(ARTIFACT_POPUP_PARAM)?.trim() ?? "";
  return isArtifactId(id) ? id : null;
}

/** `search` with `id` open on top of everything, or with no item when null. */
export function withArtifactPopup(search: string, id: string | null): string {
  const params = new URLSearchParams(search);
  params.delete(ARTIFACT_POPUP_PARAM);
  if (id) params.append(ARTIFACT_POPUP_PARAM, id);
  const next = params.toString();
  return next ? `?${next}` : "";
}

/** Whether the open item is the top popup, not under a task popup. */
export function artifactPopupOnTop(search: string): boolean {
  if (!readArtifactPopup(search)) return false;
  const names = [...new URLSearchParams(search).keys()];
  return names.lastIndexOf(ARTIFACT_POPUP_PARAM) > names.lastIndexOf(TASK_POPUP_PARAM);
}
