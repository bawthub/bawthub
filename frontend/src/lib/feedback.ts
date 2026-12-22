/**
 * TASK-3646: the general feedback list. One line from anywhere in the app,
 * done or not, with the page it was given on. A bot that fixes one marks it
 * `fixed` with a note; the user confirms (done) or sends it back (open).
 *
 * `feedback_changed` frames carry the changed row (or a deleted id);
 * windowRelays relays them as FEEDBACK_CHANGED_WINDOW_EVENT.
 */
import { RequestError } from "./requestError";

export type FeedbackStatus = "open" | "fixed" | "done";

export interface FeedbackItem {
  id: string;
  text: string;
  status: FeedbackStatus;
  fixNote: string | null;
  fixedBy: string | null;
  fixedAt: string | null;
  doneAt: string | null;
  page: string;
  subjectKind: string | null;
  subjectScope: string | null;
  subjectId: string | null;
  subjectLabel: string | null;
  rating: string | null;
  imageAssetId: string | null;
  details: Record<string, unknown> | null;
  botSlug: string | null;
  userId: string;
  createdAt: string;
}

export const FEEDBACK_CHANGED_WINDOW_EVENT = "app:feedback-changed";

export type FeedbackChange = { item: FeedbackItem } | { deletedId: string };

export function parseFeedbackChanged(detail: unknown): FeedbackChange | null {
  const raw = detail as { _type?: unknown; item?: unknown; deletedId?: unknown } | null;
  if (!raw || raw._type !== "feedback_changed") return null;
  if (typeof raw.deletedId === "string") return { deletedId: raw.deletedId };
  const item = raw.item as FeedbackItem | undefined;
  if (item && typeof item.id === "string" && typeof item.page === "string") return { item };
  return null;
}

/** Apply one change to a list kept newest first. */
export function applyFeedbackChange(list: FeedbackItem[], change: FeedbackChange): FeedbackItem[] {
  if ("deletedId" in change) return list.filter((i) => i.id !== change.deletedId);
  const at = list.findIndex((i) => i.id === change.item.id);
  if (at >= 0) return list.map((i, n) => (n === at ? change.item : i));
  return [change.item, ...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new RequestError(body.error || `Request failed (${res.status})`, res.status);
  return body;
}

export const feedbackApi = {
  list: (signal?: AbortSignal) => call<{ items: FeedbackItem[] }>("/api/feedback", { signal }).then((b) => b.items),
  create: (text: string, page: string, imageAssetId: string | null) =>
    call<{ item: FeedbackItem }>("/api/feedback", { method: "POST", body: JSON.stringify({ text, page, imageAssetId }) }).then((b) => b.item),
  setStatus: (id: string, status: FeedbackStatus) =>
    call<{ item: FeedbackItem }>(`/api/feedback/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) }).then((b) => b.item),
  remove: (id: string) => call<{ ok: true }>(`/api/feedback/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

/** Strip query/hash so "this page" matches however the page was opened. */
export function pagePath(p: string): string {
  return p.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
}

/** Items given on this page, or on a page under it (/tasks matches /tasks/TASK-1). */
export function onPage(item: FeedbackItem, page: string): boolean {
  const here = pagePath(page), there = pagePath(item.page);
  return there === here || (here !== "/" && there.startsWith(here + "/"));
}

const AREA: Record<string, string> = { avatar: "Avatar", tasks: "Tasks", chat: "Chat", bots: "Bots", ops: "Ops", settings: "Settings", tools: "Tools", voice: "Voice" };

/** "Avatar · Idle 41" / "Tasks": where an item came from, in words. */
export function feedbackWhere(item: FeedbackItem): string {
  const first = pagePath(item.page).split("/").filter(Boolean)[0] ?? "";
  const area = AREA[first] ?? (first ? first.charAt(0).toUpperCase() + first.slice(1) : "Home");
  return item.subjectLabel ? `${area} · ${item.subjectLabel}` : area;
}
