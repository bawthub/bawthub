/**
 * Playground client (TASK-2190; mailbox model TASK-2195): an inbox of
 * artifacts bots send the user. Lists are metadata only. Opening marks an
 * artifact read and returns a content path; it can be reopened until it is
 * deleted forever. Archive, Trash and read state are explicit actions.
 */

export const PLAYGROUND_KINDS = ["image", "video", "audio", "pdf", "html", "markdown", "text", "file"] as const;
export type PlaygroundKind = (typeof PLAYGROUND_KINDS)[number];
/** Read state: unopened = unread, opened = read, expired = deleted forever. */
export type PlaygroundStatus = "unopened" | "opened" | "expired";
export type PlaygroundFolder = "inbox" | "archive" | "trash" | "deleted";
export type PlaygroundView = "inbox" | "archive" | "trash";
export type PlaygroundAction = "read" | "unread" | "archive" | "unarchive" | "trash" | "restore";

export type PlaygroundArtifact = {
  id: string;
  sender_bot_id: string;
  title: string;
  note: string | null;
  kind: PlaygroundKind;
  mime: string;
  filename: string | null;
  size_bytes: number;
  created_at: string;
  opened_at: string | null;
  expired_at: string | null;
  status: PlaygroundStatus;
  archived_at?: string | null;
  trashed_at?: string | null;
  folder?: PlaygroundFolder;
  /** Content version; the sender can revise it in place (TASK-2625). Older servers omit it. */
  revision?: number;
  /** When the latest revision landed; null until the first revision. */
  updated_at?: string | null;
};

export type PlaygroundList = {
  items: PlaygroundArtifact[];
  senders: string[];
  /** Days in Trash before an artifact is deleted forever. */
  trash_days?: number;
  /** @deprecated retired with the one-time view (TASK-2195). */
  view_timeout_minutes?: number;
};

export type OpenedArtifact = { artifact: PlaygroundArtifact; content_path: string };

/** Open refused: `expired` (deleted forever) or `not_found`. */
export class PlaygroundOpenError extends Error {
  constructor(readonly code: "expired" | "not_found" | "unavailable") {
    super(code);
  }
}

const BASE = "/api/playground";

/** Default: the Inbox (what unread counts are built from). */
export async function listPlayground(signal?: AbortSignal, options: { view?: PlaygroundView; q?: string } = {}): Promise<PlaygroundList> {
  const params = new URLSearchParams();
  if (options.view) params.set("view", options.view);
  if (options.q?.trim()) params.set("q", options.q.trim());
  const query = params.toString();
  const response = await fetch(query ? `${BASE}?${query}` : BASE, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`Playground unavailable (${response.status})`);
  return response.json();
}

/** Open (or reopen): marks it read and returns the content path. */
export async function openArtifact(id: string): Promise<OpenedArtifact> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}/open`, { method: "POST" });
  if (response.status === 410) throw new PlaygroundOpenError("expired");
  if (response.status === 404) throw new PlaygroundOpenError("not_found");
  if (!response.ok) throw new PlaygroundOpenError("unavailable");
  return response.json();
}

/** Apply a mailbox action; resolves to the updated artifact. */
export async function setArtifactState(id: string, action: PlaygroundAction): Promise<PlaygroundArtifact> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}/state`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
  });
  if (!response.ok) throw new Error(`Playground action failed (${response.status})`);
  return response.json();
}

/** Delete forever (only from Trash): the content is gone for good. */
export async function deleteForever(id: string): Promise<PlaygroundArtifact> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}/delete`, { method: "POST" });
  if (!response.ok) throw new Error(`Delete failed (${response.status})`);
  return response.json();
}

/** Metadata only; never marks it read. Null when it is unknown or unreachable. */
export async function getArtifact(id: string, signal?: AbortSignal): Promise<PlaygroundArtifact | null> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}`, { signal, cache: "no-store" });
  if (!response.ok) return null;
  return response.json();
}

export function revisionOf(item: Pick<PlaygroundArtifact, "revision">): number {
  return item.revision && item.revision > 0 ? item.revision : 1;
}

/**
 * A content URL that changes with each revision, so an `<img>`, `<video>` or
 * PDF frame reloads the new bytes. The server ignores the extra parameter.
 */
export function revisionSrc(contentPath: string, revision: number): string {
  if (revision <= 1) return contentPath;
  return `${contentPath}${contentPath.includes("?") ? "&" : "?"}rev=${revision}`;
}

export const SCROLL_MESSAGE = "playground:scroll";
export type FrameScroll = { x: number; y: number };

/**
 * An HTML artifact with a small script appended that reports the frame's
 * scroll position to the viewer and restores `scroll` when the document
 * loads, so a revision swapped in live keeps the reader's place. Appended at
 * the end so it never precedes a doctype; the frame stays sandboxed.
 */
export function withScrollBridge(html: string, scroll: FrameScroll | null): string {
  const x = scroll && Number.isFinite(scroll.x) ? Math.max(0, Math.round(scroll.x)) : 0;
  const y = scroll && Number.isFinite(scroll.y) ? Math.max(0, Math.round(scroll.y)) : 0;
  const script = `(function(){var x=${x},y=${y};function restore(){if(x||y)window.scrollTo(x,y);}`
    + `restore();addEventListener("load",restore);var queued=false;addEventListener("scroll",function(){`
    + `if(queued)return;queued=true;requestAnimationFrame(function(){queued=false;`
    + `parent.postMessage({type:${JSON.stringify(SCROLL_MESSAGE)},x:window.scrollX,y:window.scrollY},"*");});},{passive:true});})();`;
  return `${html}\n<script>${script}</script>`;
}

/** Text body of an html/markdown/text artifact (served as text/plain). */
export async function fetchArtifactText(contentPath: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(contentPath, { signal, cache: "no-store" });
  if (response.status === 410) throw new PlaygroundOpenError("expired");
  if (!response.ok) throw new PlaygroundOpenError("unavailable");
  return response.text();
}

/** The kinds whose body is text the page renders itself. */
export function isTextKind(kind: PlaygroundKind): kind is "html" | "markdown" | "text" {
  return kind === "html" || kind === "markdown" || kind === "text";
}

export function kindLabel(kind: PlaygroundKind): string {
  return {
    image: "Image", video: "Video", audio: "Audio", pdf: "PDF",
    html: "Web page", markdown: "Document", text: "Text", file: "File",
  }[kind] ?? "File";
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/** Where an artifact lives; older servers send no `folder`. */
export function folderOf(item: PlaygroundArtifact): PlaygroundFolder {
  if (item.folder) return item.folder;
  if (item.status === "expired") return "deleted";
  if (item.trashed_at) return "trash";
  return item.archived_at ? "archive" : "inbox";
}

export function statusLabel(item: PlaygroundArtifact): string {
  const folder = folderOf(item);
  if (folder === "deleted") return "Deleted";
  if (folder === "trash") return "In Trash";
  return item.status === "unopened" ? "Unread" : "Read";
}

/** Days left before Trash deletes it forever; null when not in Trash. */
export function trashDaysLeft(item: PlaygroundArtifact, trashDays: number, now = Date.now()): number | null {
  if (folderOf(item) !== "trash" || !item.trashed_at) return null;
  const left = trashDays - (now - Date.parse(item.trashed_at)) / 86_400_000;
  return Number.isFinite(left) ? Math.max(0, Math.ceil(left)) : null;
}

/** "just now", "5m ago", "3h ago", "2d ago". */
export { timeAgo as sentAgo } from "@/lib/timeAgo";
