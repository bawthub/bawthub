/**
 * TASK-3335: the homepage "Look at" list, shared by server and client.
 */

/** The hard cap; the point of the list is that it stays short. */
export const LOOK_AT_CAP = 4;
export const LOOK_AT_TEXT_MAX = 160;

export interface LookAtItem {
  id: string;
  text: string;
  /** An app path ("/tasks/tasks/TASK-12"), or null for a plain line. */
  link: string | null;
  setBy: string;
  setAt: string;
  dismissedAt: string | null;
}

/** An in-app path: one leading slash, no scheme, no control characters. */
export function isLookAtLink(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2000 && value.startsWith("/") && !value.startsWith("//")
    && ![...value].some((c) => c === "\\" || c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
}

/** A coordinator's list, normalized, or why it is refused. */
export function parseLookAtInput(input: unknown): { items: { text: string; link: string | null }[] } | { error: string } {
  if (!Array.isArray(input)) return { error: "items must be a list" };
  if (input.length > LOOK_AT_CAP) return { error: `at most ${LOOK_AT_CAP} items` };
  const items: { text: string; link: string | null }[] = [];
  for (const [index, raw] of input.entries()) {
    const entry = raw as { text?: unknown; link?: unknown } | null;
    const text = typeof entry?.text === "string" ? entry.text.replace(/\s+/g, " ").trim() : "";
    if (!text) return { error: `item ${index + 1}: text is required` };
    if (text.length > LOOK_AT_TEXT_MAX) return { error: `item ${index + 1}: text over ${LOOK_AT_TEXT_MAX} characters` };
    const link = entry?.link == null || entry.link === "" ? null : entry.link;
    if (link !== null && !isLookAtLink(link)) return { error: `item ${index + 1}: link must be an app path starting with /` };
    items.push({ text, link });
  }
  return { items };
}

const TASK_REF = /TASK-\d+/i;

const TASK_CARD_PATH = /^\/tasks\/tasks\/(TASK-\d+)\/?$/i;

/** The TASK-N a link points at when it is a card link, so it can open the task popup in place. */
export function lookAtTaskRef(link: string | null): string | null {
  if (!link) return null;
  return TASK_CARD_PATH.exec(link.split(/[?#]/)[0])?.[1]?.toUpperCase() ?? null;
}

/** The small "where it opens" caption under an item, from its link. */
export function lookAtWhere(link: string | null, botName: (slug: string) => string = (s) => s): string | null {
  if (!link) return null;
  const path = link.split(/[?#]/)[0];
  const task = TASK_REF.exec(link)?.[0]?.toUpperCase();
  if (path.startsWith("/tasks")) return task ? `Card · ${task}` : "Tasks";
  if (path.startsWith("/bots/playground")) return "Playground";
  const chat = /^\/chat\/([^/]+)/.exec(path);
  if (chat) return `Chat · ${botName(decodeURIComponent(chat[1]))}`;
  if (path.startsWith("/settings")) return "Settings";
  return "Open";
}
