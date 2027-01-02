/**
 * Playground client (TASK-2190; mailbox model TASK-2195): an inbox of
 * artifacts bots send the user. Lists are metadata only. Opening marks an
 * artifact read and returns a content path; it can be reopened until it is
 * deleted forever. Archive, Trash and read state are explicit actions.
 * A revision marks it unread again (TASK-3487).
 */
import { timeAgo } from "@/lib/dates";
import { HASH_LINK_SCRIPT } from "@/lib/htmlCard/document";
import { SCREEN_ESCAPE, SCREEN_PINCH, SCREEN_SCROLL, WATCH_INNER_SCROLL } from "@/app/mockupTags/innerScroll";
import { CAPTURE_REQUEST, REMEMBER_VIEWER } from "@/lib/pageCapture/listener";
import type { PlaygroundCardState } from "@/lib/playgroundCardState";
import { failureInWords, RequestError } from "@/lib/requestError";
import { frameStorage, type FrameStorageConfig } from "./frameStorage";
import { focusAfterPress, frameBridge, watchHistory, watchReach, type FrameBridgeConfig } from "./frameBridge";
import { frameZoom } from "./frameZoom";
import { MAX_ZOOM } from "./usePinchZoom";
import { watchPinch } from "@/app/mockupTags/watchPinch";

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
  /** Whether its card still asks the user about it, or is finished (TASK-4484). */
  card_state?: PlaygroundCardState;
  /** Revisions the user approved (TASK-3801), or a card carries as its design spec. Older servers omit it. */
  approved_revisions?: number[];
  /** Who approved each and when (TASK-4946); `by` is `user` or a bot's slug. Older approvals have no entry. */
  approvals?: { revision: number; by: string; at: string }[];
  /** Whether this account may approve it; only `getArtifact` says. */
  can_approve?: boolean;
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

/** Open refused: `expired` (deleted forever) or `not_found`. Any other failure is a RequestError. */
export class PlaygroundOpenError extends Error {
  constructor(readonly code: "expired" | "not_found") {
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
  if (!response.ok) throw failureInWords(response, new RequestError("Playground is unavailable right now.", response.status));
  return response.json();
}

/** Open (or reopen): marks it read and returns the content path. */
export async function openArtifact(id: string): Promise<OpenedArtifact> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}/open`, { method: "POST" });
  if (response.status === 410) throw new PlaygroundOpenError("expired");
  if (response.status === 404) throw new PlaygroundOpenError("not_found");
  if (!response.ok) throw new RequestError(`Open failed (${response.status})`, response.status);
  return response.json();
}

/** Apply a mailbox action; resolves to the updated artifact. */
export async function batchState(view: PlaygroundView, ids: string[], action: PlaygroundAction | "delete") {
  const response = await fetch(`${BASE}/batch`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ view, action, ids }),
  });
  if (!response.ok) throw new RequestError(`Playground batch failed (${response.status})`, response.status);
}

export async function setArtifactState(id: string, action: PlaygroundAction): Promise<PlaygroundArtifact> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}/state`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
  });
  if (!response.ok) throw new RequestError(`Playground action failed (${response.status})`, response.status);
  const artifact: PlaygroundArtifact = await response.json();
  // One deleted forever meanwhile comes back unchanged: nothing happened to it.
  if (artifact.status === "expired") throw new Error("Playground action failed (deleted forever)");
  return artifact;
}

/** Record that the user approved this revision (TASK-3801); safe to repeat. */
export async function recordApproval(id: string, revision: number): Promise<void> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}/approve`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision }),
  });
  if (!response.ok) throw new RequestError(`Playground approval failed (${response.status})`, response.status);
}

/** Delete forever (only from Trash): the content is gone for good. */
export async function deleteForever(id: string): Promise<PlaygroundArtifact> {
  const response = await fetch(`${BASE}/${encodeURIComponent(id)}/delete`, { method: "POST" });
  if (!response.ok) throw new RequestError(`Delete failed (${response.status})`, response.status);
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
  if (!response.ok) throw failureInWords(response, new RequestError("Couldn't load earlier versions.", response.status));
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

/** Frame to viewer: where the reader is, and whether the page scrolls as a whole. */
export const SCROLL_MESSAGE = "playground:scroll";
/** Viewer to frame: the room to leave above the content for the viewer's bars, and how much they cover now. */
export const BARS_MESSAGE = "playground:bars";
/** Frame to viewer: a `Reach`. */
export const REACH_MESSAGE = "playground:reach";
/** Viewer to frame: undo the zoom. */
export const FIT_MESSAGE = "playground:fit";
/** However long a page is, it stays big enough to see and pinch. */
const MIN_PAGE_ZOOM = 0.1;
/** Frame to viewer: the reader followed a link in the page. */
export const LINK_MESSAGE = "playground:link";
/** `picked`: the states chosen in a mockup's pages. */
export type FrameScroll = { x: number; y: number; picked?: string[] };

/** Everything up to where a page's head begins, whichever of its tags are written out. */
const PAGE_START = /^(?:\s|<!--[\s\S]*?-->|<(?:!doctype|html|head)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'>])*>)*/i;

/**
 * An HTML artifact with `frameBridge` appended: it reports the scroll position
 * and restores `scroll` when the document loads, so a revision swapped in live
 * keeps the reader's place. `watchHistory` and `focusAfterPress` go in the head,
 * ahead of the page's own scripts; nothing precedes a doctype. The frame stays sandboxed.
 *
 * Panels and a mockup's screens scroll while the page itself stays put
 * (TASK-4088), so how far down the reader is in one is reported beside it.
 */
export function withScrollBridge(html: string, scroll: FrameScroll | null): string {
  const at = (value: number | undefined) => (value && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);
  const config: FrameBridgeConfig = {
    x: at(scroll?.x), y: at(scroll?.y), picked: scroll?.picked ?? [],
    report: SCROLL_MESSAGE, bars: BARS_MESSAGE, reach: REACH_MESSAGE, screen: SCREEN_SCROLL, screenEscape: SCREEN_ESCAPE, screenPinch: SCREEN_PINCH, fit: FIT_MESSAGE, zoom: { min: MIN_PAGE_ZOOM, max: MAX_ZOOM }, capture: CAPTURE_REQUEST, link: LINK_MESSAGE,
  };
  const script = `(function(){${WATCH_INNER_SCROLL}(${frameBridge})(${JSON.stringify(config).replace(/</g, "\\u003c")},watchInner,${watchReach},${watchPinch},${frameZoom});})();`;
  const first = `<script>${REMEMBER_VIEWER}(${watchHistory})(function(){window.__bhViewer.postMessage({type:"${REACH_MESSAGE}",what:"escape"},"*")});(${focusAfterPress})();</script>`;
  return `${html.replace(PAGE_START, (start) => start + first)}\n<script>${script}${HASH_LINK_SCRIPT}</script>`;
}

/** A doctype the browser would heed: only spaces and whole comments come before it. */
const DOCTYPE = /^(?:[\t\n\f\r ]|<!--(?:-?>|(?!-?>)(?:(?!--!?>)[\s\S])*--!?>))*<!doctype[^>]*>/i;

/**
 * The page with its forms kept in it (TASK-5099): the frame allows forms so the
 * page's own submit code runs, and this stops one no code handles from loading
 * another page over what was typed, or sending it to another site. A browser
 * ignores the policy outside the head, so it goes first, after only a doctype:
 * there it always opens the head, whatever tags the page starts with.
 */
export function withFormsKeptInPage(html: string): string {
  const start = DOCTYPE.exec(html)?.[0] ?? "";
  return `${start}<meta http-equiv="Content-Security-Policy" content="form-action 'none'">${html.slice(start.length)}`;
}

/** Frame to viewer: it is listening for what changes in its saved data. */
export const STORAGE_READY = "playground:storage-ready";
/** Frame to viewer: the page saved one key, or removed it. */
export const STORAGE_SAVE = "playground:storage-save";
/** Viewer to frame: keys another window or device changed. */
export const STORAGE_CHANGED = "playground:storage-changed";

/** The page with a `localStorage` that keeps `saved` (TASK-4926), there before its own scripts run. */
export function withFrameStorage(html: string, saved: [string, string][], limit: number): string {
  const config: FrameStorageConfig = { saved, limit, ready: STORAGE_READY, save: STORAGE_SAVE, changed: STORAGE_CHANGED };
  const script = `<script>(${frameStorage})(${JSON.stringify(config).replace(/</g, "\\u003c")});</script>`;
  return html.replace(PAGE_START, (start) => start + script);
}

export const MEDIA_REQUEST = "playground:media-request";
export const MEDIA_MESSAGE = "playground:media";
/** Uploads bigger than this stay unloaded rather than fill the tab's memory. */
export const MEDIA_MAX_BYTES = 256 * 1024 * 1024;

/**
 * `src`/`poster` values that point at one of the user's uploads, on any host
 * (bots often write the prod origin while the reader is on dev), optionally a
 * thumb/preview/full variant. Query strings are dropped.
 */
const UPLOAD_ATTR_RE = /(\s)(src|poster)(\s*=\s*)(["'])(?:https?:\/\/[^"'\s/]+)?\/api\/chat\/uploads\/(ma_[0-9A-Za-z]{10,40})(\/thumb|\/preview|\/full)?(?:\?[^"']*)?\4/gi;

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
    + `window.addEventListener("message",function(e){var d=e.data;if(e.source!==window.__bhViewer||!d||d.type!==${JSON.stringify(MEDIA_MESSAGE)}||!want[d.path]||!d.blob)return;`
    + `var url=URL.createObjectURL(d.blob);want[d.path].forEach(function(t){var el=t[0];el.setAttribute(t[1],url);`
    + `var media=el.tagName==="SOURCE"?el.parentElement:null;if(media&&media.load)media.load();});});`
    + `window.__bhViewer.postMessage({type:${JSON.stringify(MEDIA_REQUEST)},paths:Object.keys(want)},"*");})();`;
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

/** The same attributes inside a mockup's own frames (`<bh-page>`), whose documents sit escaped in an attribute. */
const FRAMED_UPLOAD_RE = /(\s(?:src|poster)\s*=\s*&quot;)(?:https?:\/\/[^"'\s/&]+)?(\/api\/chat\/uploads\/ma_[0-9A-Za-z]{10,40}(?:\/thumb|\/preview|\/full)?)(?:\?(?:(?!&quot;)[^"'\s])*)?(?=&quot;)/gi;

/** The uploads a mockup's own frames show. The media bridge can't reach into those. */
export function framedUploads(html: string): string[] {
  return [...new Set(Array.from(html.matchAll(FRAMED_UPLOAD_RE), (match) => match[2]))];
}

/** Those uploads written into the frames as data URIs; one that isn't in `uris` stays as it was. */
export function fillFramedUploads(html: string, uris: ReadonlyMap<string, string>): string {
  if (!uris.size) return html;
  return html.replace(FRAMED_UPLOAD_RE, (whole, start: string, path: string) => (uris.has(path) ? start + uris.get(path) : whole));
}

/** Pictures bigger than this aren't written into a page. */
const FRAMED_MAX_BYTES = 12 * 1024 * 1024;

/** An uploaded picture as a data URI, or null when it's missing, too big or not a picture. */
export async function fetchUploadDataUri(path: string, signal?: AbortSignal): Promise<string | null> {
  const blob = await fetchUploadBlob(path, signal);
  if (!blob?.type.startsWith("image/") || blob.size > FRAMED_MAX_BYTES) return null;
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function fetchContent(contentPath: string, init: RequestInit): Promise<Response> {
  const response = await fetch(contentPath, { ...init, cache: "no-store" });
  if (response.status === 410) throw new PlaygroundOpenError("expired");
  // 416: a range was asked of an empty file, which is there all the same.
  if (!response.ok && response.status !== 416) throw new RequestError(`Open failed (${response.status})`, response.status);
  return response;
}

/** Text body of an html/markdown/text artifact (served as text/plain). */
export async function fetchArtifactText(contentPath: string, signal?: AbortSignal): Promise<string> {
  return (await fetchContent(contentPath, { signal })).text();
}

/** Rejects when the file can't be had; asks for its first byte only. */
export async function checkArtifactFile(contentPath: string, signal?: AbortSignal): Promise<void> {
  const response = await fetchContent(contentPath, { signal, headers: { Range: "bytes=0-0" } });
  await response.body?.cancel();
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

/** Where an artifact lives; older servers send no `folder`. */
export function folderOf(item: PlaygroundArtifact): PlaygroundFolder {
  if (item.folder) return item.folder;
  if (item.status === "expired") return "deleted";
  if (item.trashed_at) return "trash";
  return item.archived_at ? "archive" : "inbox";
}

/** Days left before Trash deletes it forever; null when not in Trash. A server clock ahead of this one never adds a day. */
export function trashDaysLeft(item: PlaygroundArtifact, trashDays: number, now = Date.now()): number | null {
  if (folderOf(item) !== "trash" || !item.trashed_at) return null;
  const left = trashDays - (now - Date.parse(item.trashed_at)) / 86_400_000;
  return Number.isFinite(left) ? Math.min(trashDays, Math.max(0, Math.ceil(left))) : null;
}

/** "just now", "5m ago", "3h ago", "2d ago". */
export { timeAgo as sentAgo } from "@/lib/dates";

/**
 * The artifact's modified time (TASK-3487): "edited 5m ago" once revised,
 * otherwise when it was sent ("5m ago"). Lists sort by the same time.
 */
export function modifiedAgo(item: Pick<PlaygroundArtifact, "created_at" | "updated_at">, now = Date.now()): string {
  return item.updated_at ? `edited ${timeAgo(item.updated_at, now)}` : timeAgo(item.created_at, now);
}
