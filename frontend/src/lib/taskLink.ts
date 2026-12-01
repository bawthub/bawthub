// Task quicklinks are first-party UI destinations, not API URLs. Resolve only
// exact supported paths on this origin or a sibling host of it (see
// siblingOrigin.ts); leave everything else to the browser's normal link behavior.
import { isSiblingOrigin } from "./siblingOrigin";

const TASK_REF_RE = /^(?:TASK-\d+|c[a-z0-9]{20,})$/i;
/** The task popup's own URL parameter; see app/tasks/taskModalUrl.ts. */
const TASK_MODAL_PARAM = "taskModal";

/** A TASK-N short id or a task cuid. */
export function isTaskRef(ref: string): boolean {
  return TASK_REF_RE.test(ref);
}

/** Short ids compare case-insensitively; cuids are kept as given. */
export function normalizeTaskRef(ref: string): string {
  return /^TASK-/i.test(ref) ? ref.toUpperCase() : ref;
}

type LinkActivation = Pick<MouseEvent, "button" | "defaultPrevented" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

/** Leave middle-click and modifier clicks to the browser's native href handling. */
export function isOrdinaryTaskLinkActivation(event: LinkActivation): boolean {
  return !event.defaultPrevented && event.button === 0 &&
    !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function taskRefFromLink(
  href: string,
  currentUrl = typeof window === "undefined" ? "http://localhost/" : window.location.href,
): string | null {
  let url: URL;
  let current: URL;
  try {
    url = new URL(href, currentUrl);
    current = new URL(currentUrl);
  } catch {
    return null;
  }
  if (url.username || url.password || !isSiblingOrigin(url, current)) {
    return null;
  }

  const path = url.pathname.replace(/\/$/, "");
  let ref: string | null = null;
  if (path.startsWith("/tasks/tasks/")) {
    const parts = path.split("/");
    if (parts.length !== 4) return null;
    try {
      ref = decodeURIComponent(parts[3]);
    } catch {
      return null;
    }
  } else if (url.searchParams.has(TASK_MODAL_PARAM)) {
    // A copied URL of any page with the task popup open.
    ref = url.searchParams.get(TASK_MODAL_PARAM);
  } else if (path === "/tasks/projects") {
    ref = url.searchParams.get("task");
  }

  if (!ref || !isTaskRef(ref)) return null;
  return normalizeTaskRef(ref);
}
