/**
 * Playground client (TASK-2190; mailbox model TASK-2195): an inbox of
 * artifacts bots send the user. Lists are metadata only. Opening marks an
 * artifact read and returns a content path; it can be reopened until it is
 * deleted forever. Archive, Trash and read state are explicit actions.
 * A revision marks it unread again (TASK-3487).
 */
import { timeAgo } from "@/lib/timeAgo";
import { HASH_LINK_SCRIPT } from "@/lib/htmlCard/document";
import { SCREEN_SCROLL, WATCH_INNER_SCROLL } from "@/lib/mockupTags/innerScroll";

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
  /** The bot that made the latest revision (TASK-3487); null until revised. */
  revised_by_bot_id?: string | null;
  /** The card this artifact belongs to, `TASK-N` (TASK-3631); null when none. */
  task_id?: string | null;
  /** Revisions the user approved (TASK-3801). Older servers omit it. */
  approved_revisions?: number[];
};

export type PlaygroundList = {
  items: PlaygroundArtifact[];
  matching_ids?: string[];
  unread?: number;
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
export async function listPlayground(signal?: AbortSignal, options: { view?: PlaygroundView; q?: string; sender?: string | null; selection?: boolean } = {}): Promise<PlaygroundList> {
  const params = new URLSearchParams();
  if (options.sender) params.set("bot", options.sender);
  if (options.selection) params.set("selection", "true");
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
export async function batchState(view: PlaygroundView, ids: string[], action: PlaygroundAction | "delete") {
  const response = await fetch(`${BASE}/batch`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ view, action, ids }),
  });
  if (!response.ok) throw new Error(`Playground batch failed (${response.status})`);
}

export async function setArtifactState(id: string, action: PlaygroundAction): Promise<PlaygroundArtifact> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}/state`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
  });
  if (!response.ok) throw new Error(`Playground action failed (${response.status})`);
  return response.json();
}

/** Record that the user approved this revision (TASK-3801); safe to repeat. */
export async function recordApproval(id: string, revision: number): Promise<void> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}/approve`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision }),
  });
  if (!response.ok) throw new Error(`Playground approval failed (${response.status})`);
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

/** An earlier revision's metadata (TASK-3487); its content is read with `versionSrc`. */
export type PlaygroundVersion = {
  revision: number; author_bot_id: string; created_at: string; kind: PlaygroundKind; filename?: string | null;
};

/** Earlier revisions, oldest first; empty when the server has none or can't say. */
export async function listVersions(id: string, signal?: AbortSignal): Promise<PlaygroundVersion[]> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}/versions`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error(`Versions unavailable (${response.status})`);
  const body = await response.json() as { items?: PlaygroundVersion[] };
  return Array.isArray(body.items) ? body.items : [];
}

/** The content URL for an earlier revision, readable with the same view token. */
export function versionSrc(contentPath: string, revision: number): string {
  return `${contentPath}${contentPath.includes("?") ? "&" : "?"}version=${revision}`;
}

export type VersionChoice = {
  revision: number; at: string; bot: string; latest: boolean; kind: PlaygroundKind; filename: string | null;
};

/**
 * The history picker's entries, newest first: the live revision (made by its
 * reviser, else the sender, at its modified time) and each earlier version.
 */
export function versionChoices(item: PlaygroundArtifact, earlier: PlaygroundVersion[]): VersionChoice[] {
  const current = revisionOf(item);
  const latest: VersionChoice = {
    revision: current, latest: true,
    at: item.updated_at || item.created_at,
    bot: item.revised_by_bot_id || item.sender_bot_id,
    kind: item.kind, filename: item.filename,
  };
  const older = earlier
    .filter((v) => v.revision < current)
    .map((v) => ({
      revision: v.revision, at: v.created_at, bot: v.author_bot_id, latest: false,
      kind: v.kind, filename: v.filename ?? null,
    }))
    .sort((a, b) => b.revision - a.revision);
  return [latest, ...older];
}

/** "Dec 19, 11:02 AM" in the reader's locale and zone. */
export function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export const SCROLL_MESSAGE = "playground:scroll";
/** Viewer to frame: more room is coming at the top. The frame answers ROOM_READY, then keeps its content still when resized. */
export const ROOM_MESSAGE = "playground:room";
export const ROOM_READY = "playground:room-ready";
export type FrameScroll = { x: number; y: number };

/**
 * An HTML artifact with a small script appended that reports the frame's
 * scroll position to the viewer and restores `scroll` when the document
 * loads, so a revision swapped in live keeps the reader's place. Appended at
 * the end so it never precedes a doctype; the frame stays sandboxed.
 *
 * `inner` is how far down the reader is in a panel or a mockup's screen, which
 * scroll while the page itself stays put (TASK-4088).
 */
export function withScrollBridge(html: string, scroll: FrameScroll | null): string {
  const x = scroll && Number.isFinite(scroll.x) ? Math.max(0, Math.round(scroll.x)) : 0;
  const y = scroll && Number.isFinite(scroll.y) ? Math.max(0, Math.round(scroll.y)) : 0;
  const script = `(function(){var x=${x},y=${y},inner=0;function restore(){if(x||y)window.scrollTo(x,y);}`
    + `function report(){parent.postMessage({type:${JSON.stringify(SCROLL_MESSAGE)},x:window.scrollX,y:window.scrollY,inner:inner},"*");}`
    + `function within(top){inner=top;report();}${WATCH_INNER_SCROLL}watchInner(within,false);`
    + `addEventListener("message",function(e){var d=e.data;if(!d||d.type!==${JSON.stringify(SCREEN_SCROLL)}||typeof d.y!=="number")return;`
    + `if([].some.call(document.querySelectorAll("iframe"),function(f){return f.contentWindow===e.source}))within(d.y);});`
    + `restore();addEventListener("load",function(){restore();report();});var queued=false,last=window.scrollY,from=null;addEventListener("scroll",function(){`
    + `last=window.scrollY;if(queued)return;queued=true;requestAnimationFrame(function(){queued=false;report();});},{passive:true});`
    // `last` is the position before the resize: at the page's end the browser has already moved it.
    + `addEventListener("message",function(e){if(e.source!==parent||!e.data||e.data.type!==${JSON.stringify(ROOM_MESSAGE)})return;`
    + `from=window.innerHeight;parent.postMessage({type:${JSON.stringify(ROOM_READY)}},"*");});`
    + `addEventListener("resize",function(){if(from===null)return;var grew=window.innerHeight-from;from=null;`
    + `if(!(grew>0))return;var top=last;window.scrollTo({left:window.scrollX,top:top-grew,behavior:"instant"});`
    // Whatever the page can't scroll back (the reader is inside a panel) slides up instead of jumping.
    + `var rest=grew-(top-window.scrollY);if(rest>1&&!matchMedia("(prefers-reduced-motion: reduce)").matches)`
    + `document.documentElement.animate([{transform:"translateY("+rest+"px)"},{transform:"none"}],{duration:180,easing:"ease-out"});});})();`;
  return `${html}\n<script>${script}${HASH_LINK_SCRIPT}</script>`;
}

export const MEDIA_REQUEST = "playground:media-request";
export const MEDIA_MESSAGE = "playground:media";
/** Uploads bigger than this stay unloaded rather than fill the tab's memory. */
export const MEDIA_MAX_BYTES = 256 * 1024 * 1024;

/**
 * `src`/`poster` values that point at one of the user's uploads, on any host
 * (bots often write the prod origin while the reader is on dev), optionally a
 * thumb/preview variant. Query strings are dropped.
 */
const UPLOAD_ATTR_RE = /(\s)(src|poster)(\s*=\s*)(["'])(?:https?:\/\/[^"'\s/]+)?\/api\/chat\/uploads\/(ma_[0-9A-Za-z]{10,40})(\/thumb|\/preview)?(?:\?[^"']*)?\4/gi;

/**
 * TASK-3164: the frame is sandboxed without allow-same-origin, so its own
 * requests carry no sign-in and an embedded upload comes back as a sign-in
 * redirect. Rename those `src`/`poster` attributes to `data-pg-src`/
 * `data-pg-poster` (same-origin upload path) and append a script that asks
 * the viewer for them; the viewer fetches each with the user's session and
 * posts the bytes back, and the frame plays them from its own blob: URL.
 * `paths` lists what the document may ask for; anything else is refused.
 */
export function withMediaBridge(html: string): { html: string; paths: Set<string> } {
  const paths = new Set<string>();
  const rewritten = html.replace(UPLOAD_ATTR_RE, (_m, space: string, attr: string, eq: string, quote: string, id: string, variant?: string) => {
    const path = `/api/chat/uploads/${id}${variant ?? ""}`;
    paths.add(path);
    return `${space}data-pg-${attr.toLowerCase()}${eq}${quote}${path}${quote}`;
  });
  if (!paths.size) return { html, paths };
  const script = `(function(){var want={};["src","poster"].forEach(function(a){`
    + `document.querySelectorAll("[data-pg-"+a+"]").forEach(function(el){var p=el.getAttribute("data-pg-"+a);(want[p]=want[p]||[]).push([el,a]);});});`
    + `addEventListener("message",function(e){var d=e.data;if(e.source!==parent||!d||d.type!==${JSON.stringify(MEDIA_MESSAGE)}||!want[d.path]||!d.blob)return;`
    + `var url=URL.createObjectURL(d.blob);want[d.path].forEach(function(t){var el=t[0];el.setAttribute(t[1],url);`
    + `var media=el.tagName==="SOURCE"?el.parentElement:null;if(media&&media.load)media.load();});});`
    + `parent.postMessage({type:${JSON.stringify(MEDIA_REQUEST)},paths:Object.keys(want)},"*");})();`;
  return { html: `${rewritten}\n<script>${script}</script>`, paths };
}

/** One upload's bytes for the frame, or null when missing, refused or too big. */
export async function fetchUploadBlob(path: string, signal?: AbortSignal): Promise<Blob | null> {
  const response = await fetch(path, { signal });
  if (!response.ok) return null;
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MEDIA_MAX_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const blob = await response.blob();
  return blob.size > MEDIA_MAX_BYTES ? null : blob;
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

/**
 * The artifact's modified time (TASK-3487): "edited 5m ago" once revised,
 * otherwise when it was sent ("5m ago"). Lists sort by the same time.
 */
export function modifiedAgo(item: Pick<PlaygroundArtifact, "created_at" | "updated_at">, now = Date.now()): string {
  return item.updated_at ? `edited ${timeAgo(item.updated_at, now)}` : timeAgo(item.created_at, now);
}
