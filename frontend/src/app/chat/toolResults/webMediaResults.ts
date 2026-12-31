/**
 * Web and media tool results (TASK-2622): web searches, crawl4ai pages,
 * attachments, generated speech and images, parsed into view models plus a header summary each. React-free.
 */

import { asRecord, clip, closeJson, finishedResult, list, num, plural, records, str, toolArgs, unwrapToolResult, type Json } from "./parse";

/* ─── Web search ────────────────────────────────────────── */

/** `facts`: who wrote it, when, and its upvotes, views or likes. */
export interface SearchHit { title: string; url: string; snippet?: string; facts?: string }
/** `problem`: why nothing could be searched, which is not the same as finding nothing. */
export interface SearchView { query?: string; providers: string[]; hits: SearchHit[]; answer?: string; problem?: string }

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Search snippets arrive with <strong> marks and HTML entities; show the words. */
export function plainSnippet(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
      if (code[0] === "#") {
        const point = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
      }
      return ENTITIES[code.toLowerCase()] ?? whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Fetched pages arrive as Markdown whose site menus are runs of links and
 * images; shown as plain text that is URL soup. Keep the words: drop images,
 * reduce links to their text, and collapse the blank lines left behind.
 */
export function readablePageText(markdown: string): string {
  let text = markdown;
  // Images, including an image nested as a link's text ([![](src)](href)).
  for (let pass = 0; pass < 2; pass += 1) text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)(?=\[)/g, "$1 · ") // menu runs: [A](x)[B](y) → "A · B"
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function hitOf(raw: Json): SearchHit | null {
  const url = str(raw.url) ?? str(raw.link);
  if (!url) return null;
  // Posts from the retired x_search tool have no title: the post text leads, its date follows.
  const post = str(raw.text);
  if (!str(raw.title) && post) {
    const text = plainSnippet(post);
    const title = clip(text, 120);
    const likes = num(raw.likes);
    // The full text only when the title had to cut it; then date and likes.
    const meta = [str(raw.created_at)?.slice(0, 10), likes != null ? plural(likes, "like") : undefined].filter(Boolean).join(" · ");
    return { title, url, snippet: [title === text ? undefined : text, meta].filter(Boolean).join(" · ") || undefined };
  }
  const snippet = str(raw.snippet) ?? str(raw.description) ?? str(raw.content);
  const published = str(raw.published);
  const facts = [str(raw.author), published === "undated" ? undefined : published?.slice(0, 10), str(raw.popularity)].filter(Boolean).join(" · ");
  return { title: plainSnippet(str(raw.title) ?? url), url, snippet: snippet ? plainSnippet(snippet) : undefined, ...(facts ? { facts } : {}) };
}

function searchOf(value: unknown): SearchView | null {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.results)) return null;
  const hits = records(record.results).map(hitOf).filter((hit): hit is SearchHit => hit !== null);
  const problem = hits.length ? undefined : str(record.error);
  return {
    query: str(record.query),
    providers: [...list(record.providers), record.provider].filter((item): item is string => typeof item === "string"),
    hits,
    ...(problem ? { problem } : {}),
  };
}

/** The harness's closing instruction to the bot, not part of the answer. */
const SEARCH_REMINDER = /\n*REMINDER: You MUST include the sources[^\n]*\s*$/;

/** Text stored only up to a size limit: drop a half-written link and mark the cut. */
export function endCutText(text: string): string {
  const kept = text.trimEnd().replace(/!?\[[^\]\n]*(?:\](?:\([^)\n]*)?)?$/, "").trimEnd();
  return kept && `${kept}…`;
}

/**
 * Claude's built-in WebSearch: `Web search results for query: "q"`, one or
 * more `Links: [json]` lines, and the written answer around them. `cut` reads
 * a stored beginning, whose last Links line may stop mid-value.
 */
function nativeSearchOf(value: unknown, cut = false): SearchView | null {
  if (typeof value !== "string") return null;
  const head = /^Web search results for query: "([\s\S]*?)"[ \t]*(?:\n|$)/.exec(value);
  if (!head) return null;
  const hits: SearchHit[] = [];
  const prose: string[] = [];
  for (const line of value.slice(head[0].length).replace(SEARCH_REMINDER, "").split("\n")) {
    if (!line.startsWith("Links: [")) {
      if (line.trim() !== "No links found.") prose.push(line);
      continue;
    }
    const json = line.slice("Links: ".length);
    let links: unknown;
    try {
      links = JSON.parse(json);
    } catch {
      links = cut ? closeJson(json, "lastElement") : null;
    }
    if (!Array.isArray(links)) return null;
    hits.push(...records(links).map(hitOf).filter((hit): hit is SearchHit => hit !== null));
  }
  const answer = prose.join("\n").trim();
  return { query: head[1], providers: [], hits, answer: (cut ? endCutText(answer) : answer) || undefined };
}

/**
 * llm-bawt's own `search` tool (TASK-3714): "Found N results:" then numbered
 * `N. **Title**` blocks, each with snippet lines and a `Source: url` line.
 */
export function textSearchOf(value: unknown): SearchView | null {
  if (typeof value !== "string") return null;
  const text = value.trimStart();
  if (text.startsWith("No results found for your search query")) return { providers: [], hits: [] };
  if (!/^Found \d+ results?:/.test(text)) return null;
  const hits: SearchHit[] = [];
  for (const block of text.split(/\n(?=\d+\. \*\*)/).slice(1)) {
    const lines = block.split("\n");
    const title = /^\d+\. \*\*(.*)\*\*\s*$/.exec(lines[0])?.[1];
    const body = lines.slice(1).map((line) => line.trim());
    const url = body.find((line) => line.startsWith("Source: "))?.slice("Source: ".length).trim();
    if (!title || !url) return null;
    const snippet = plainSnippet(body.filter((line) => line && !line.startsWith("Source: ") && !line.startsWith("Relevance: ")).join(" "));
    hits.push({ title: plainSnippet(title), url, snippet: snippet || undefined });
  }
  return hits.length ? { providers: [], hits } : null;
}

export function parseWebSearch(raw: unknown): SearchView | null {
  return unwrapToolResult(raw, (value) => searchOf(value) ?? nativeSearchOf(value) ?? textSearchOf(value));
}

/** The stored beginning of a search whose complete result is gone. */
export function parseCutWebSearch(raw: unknown): SearchView | null {
  return nativeSearchOf(raw, true);
}

export function webSearchSummary(call: { arguments: unknown; result: unknown; status?: string; error?: boolean }): string | null {
  const view = finishedResult(call, parseWebSearch);
  if (!view) return null;
  if (view.problem) return clip(view.problem, 90);
  const query = view.query ?? str(toolArgs(call.arguments).query);
  const count = view.hits.length ? plural(view.hits.length, "result") : "No results";
  return query ? `${count} for “${clip(query, 60)}”` : count;
}

/* ─── Claude's WebFetch ─────────────────────────────────── */

/** `answer`: written from the page. `page`: the page's own text. `notice`: a refusal or redirect. */
export interface FetchView { kind: "answer" | "page" | "notice"; text: string }

const FETCH_NOTICE = /^(?:REDIRECT DETECTED:|The server returned HTTP \d)/;
/** The page's text inside its envelope; a stored beginning has no closing tag. */
const FETCHED_CONTENT = /^Fetched [^\n]*\n(?:[^\n]*\n)*?<fetched-web-content>\n?([\s\S]*?)(?:<\/fetched-web-content>\s*)?$/;

/** Text of a string result or of its text blocks; null for any other JSON. */
function resultProse(raw: unknown): string | null {
  let value = raw;
  if (typeof raw === "string") {
    if (!/^\s*[[{]/.test(raw)) return raw;
    try {
      value = JSON.parse(raw);
    } catch {
      return raw; // Prose that opens with a link or a bracket.
    }
  }
  if (!Array.isArray(value) || value.length === 0) return null;
  const texts = value.map((item) => asRecord(item)).map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : null));
  return texts.some((text) => text === null) ? null : texts.join("\n\n");
}

export function parseWebFetch(raw: unknown): FetchView | null {
  const text = resultProse(raw)?.trim();
  if (!text) return null;
  if (FETCH_NOTICE.test(text)) return { kind: "notice", text };
  const page = FETCHED_CONTENT.exec(text)?.[1];
  return page === undefined ? { kind: "answer", text } : { kind: "page", text: page.trim() };
}

/* ─── crawl4ai pages ────────────────────────────────────── */

export interface PageView { url?: string; title?: string; markdown: string }
/** One page for `md`; every returned page for a multi-URL `crawl`. */
export interface CrawlView { pages: PageView[] }

/** First markdown heading, as the page's title when crawl4ai gives none. */
function headingOf(markdown: string): string | undefined {
  const line = markdown.split("\n").find((item) => /^#{1,3}\s+\S/.test(item));
  return line ? line.replace(/^#+\s+/, "").trim() : undefined;
}

function pageOf(source: Json): PageView | null {
  const md = source.markdown;
  const markdown = str(md) ?? str(asRecord(md)?.fit_markdown) ?? str(asRecord(md)?.raw_markdown);
  if (markdown == null) return null;
  const title = str(asRecord(source.metadata)?.title) ?? str(source.title) ?? headingOf(markdown);
  return { url: str(source.url), title, markdown };
}

function crawlOf(value: unknown): CrawlView | null {
  const record = asRecord(value);
  if (!record) return null;
  // crawl returns {results: [{url, markdown: {raw_markdown} | string, metadata: {title}}]}.
  if (Array.isArray(record.results)) {
    const pages = records(record.results).map(pageOf);
    // A page the view cannot read would be silently dropped; show the generic body instead.
    if (pages.length === 0 || pages.some((page) => page === null) || pages.length !== record.results.length) return null;
    return { pages: pages as PageView[] };
  }
  const page = pageOf(record);
  return page ? { pages: [page] } : null;
}

/**
 * llm-bawt's `web_fetch` tool (TASK-3714): `Title:`, `URL:` and `Description:`
 * header lines, a `---` rule, then the page as markdown. The description leads
 * the page text, so the excerpt reads as what the page is about.
 */
export function fetchedPageOf(value: unknown): CrawlView | null {
  if (typeof value !== "string") return null;
  const text = value.trimStart();
  const rule = text.indexOf("\n---\n");
  if (rule < 0 || !/^(Title|URL): /.test(text)) return null;
  const fields = new Map<string, string>();
  for (const line of text.slice(0, rule).split("\n")) {
    const match = /^(Title|URL|Description): (.*)$/.exec(line);
    if (match) fields.set(match[1], match[2].trim());
    else if (line.trim()) return null;
  }
  if (!fields.has("URL")) return null;
  const body = text.slice(rule + "\n---\n".length).replace(/^\n+/, "");
  const description = fields.get("Description");
  return { pages: [{ url: fields.get("URL"), title: fields.get("Title"), markdown: description ? `${description}\n\n${body}` : body }] };
}

export function parseCrawlPage(raw: unknown): CrawlView | null {
  return unwrapToolResult(raw, (value) => crawlOf(value) ?? fetchedPageOf(value));
}

export function crawlSummary(call: { arguments: unknown; result: unknown; status?: string; error?: boolean }): string | null {
  const view = finishedResult(call, parseCrawlPage);
  if (!view) return null;
  if (view.pages.length > 1) return plural(view.pages.length, "page");
  const [page] = view.pages;
  const label = page.title ?? page.url ?? str(toolArgs(call.arguments).url);
  return label ? clip(label) : null;
}

/* ─── Attachments ───────────────────────────────────────── */

export type AttachmentItem =
  /** Loaded and viewable here: `thumb` is set for chat uploads, which have a thumbnail route. */
  | { kind: "image"; ref: string; url: string; thumb?: string; bytes?: number }
  /** Loaded for the bot, but its reference is not an app path this view will fetch. */
  | { kind: "loaded"; ref: string; bytes?: number }
  | { kind: "failed"; ref: string; error: string };

export interface AttachmentView { ref?: string; items: AttachmentItem[]; omitted?: number; note?: string }

/** Only app-relative upload paths are loaded; anything else is listed, not fetched. */
export function uploadUrl(ref: string | undefined): string | undefined {
  if (!ref) return undefined;
  if (/^\/api\/chat\/uploads\/[\w-]+$/.test(ref)) return ref;
  const asset = /^\/v1\/uploads\/([\w-]+)$/.exec(ref)?.[1] ?? (/^ma_[\w]+$/.test(ref) ? ref : undefined);
  return asset ? `/api/chat/uploads/${asset}` : undefined;
}

/** Older uploads are served from this app path, without a thumbnail route. */
export function legacyUploadUrl(ref: string): string | undefined {
  return /^\/api\/uploads\/serve\/[\w-]+(?:\/[\w.-]+)*$/.test(ref) && !ref.includes("..") ? ref : undefined;
}

function attachmentItemOf(item: Json): AttachmentItem | null {
  const ref = str(item.ref);
  if (!ref) return null;
  const error = str(item.error);
  if (error) return { kind: "failed", ref, error };
  const bytes = num(item.bytes);
  const upload = uploadUrl(ref);
  if (upload) return { kind: "image", ref, url: upload, thumb: `${upload}/thumb`, bytes };
  const legacy = legacyUploadUrl(ref);
  return legacy ? { kind: "image", ref, url: legacy, bytes } : { kind: "loaded", ref, bytes };
}

function attachmentOf(value: unknown): AttachmentView | null {
  const record = asRecord(value);
  // A whole-call failure ({ref, error}) has nothing to show but the error: generic body.
  if (!record || record.error != null) return null;
  const note = str(record.note);
  if (!Array.isArray(record.items)) {
    // A task without images says so: {ref, images: 0, note}.
    return note && num(record.images) === 0 ? { ref: str(record.ref), items: [], note } : null;
  }
  const items = records(record.items).map(attachmentItemOf);
  if (items.some((item) => item === null)) return null;
  return { ref: str(record.ref), items: items as AttachmentItem[], omitted: num(record.omitted), note };
}

export function parseAttachment(raw: unknown): AttachmentView | null {
  return unwrapToolResult(raw, attachmentOf);
}

/** The card holds pictures and nothing else. Until its result is here a call
 *  counts as one unless it is reading on in a text, so the result lands in place. */
export function attachmentPictures(call: { arguments: unknown; result?: unknown; status?: string; error?: boolean }): boolean {
  if (call.error === true) return false;
  if (call.status === "pending" || call.result == null) return !num(toolArgs(call.arguments).text_from);
  const view = finishedResult(call, parseAttachment);
  return !!view?.items.length && !view.omitted && view.items.every((item) => item.kind === "image");
}

export function attachmentSummary(call: { arguments: unknown; result: unknown; status?: string; error?: boolean }): string | null {
  const view = finishedResult(call, parseAttachment);
  if (!view) return null;
  const loaded = view.items.filter((item) => item.kind !== "failed").length;
  const failed = view.items.length - loaded;
  if (loaded === 0 && failed === 1) {
    const only = view.items[0];
    return only.kind === "failed" ? `Couldn't load: ${clip(only.error, 60)}` : null;
  }
  const count = loaded ? plural(loaded, "image") : failed ? "No images loaded" : "No images";
  const from = view.ref && /^TASK-\d+$/i.test(view.ref) ? ` from ${view.ref.toUpperCase()}` : "";
  return `${count}${from}${failed && loaded ? ` · ${failed} failed` : failed > 1 ? ` (${failed} failed)` : ""}`;
}

/* ─── Generated speech and images ───────────────────────── */

export interface SpeechView { url: string; voice?: string; seconds?: number }

function speechOf(value: unknown): SpeechView | null {
  const record = asRecord(value);
  const url = record && uploadUrl(str(record.asset_id));
  if (!record || !url || (record.duration_seconds == null && record.voice == null)) return null;
  return { url, voice: str(record.voice), seconds: num(record.duration_seconds) };
}

export function parseSpeech(raw: unknown): SpeechView | null {
  return unwrapToolResult(raw, speechOf);
}

export function speechSummary(call: { arguments: unknown; result: unknown; status?: string; error?: boolean }): string | null {
  const view = finishedResult(call, parseSpeech);
  if (!view) return null;
  const text = str(toolArgs(call.arguments).text);
  const length = view.seconds != null ? `${view.seconds.toFixed(1)} s` : undefined;
  return [text ? `“${clip(text, 60)}”` : view.voice, length].filter(Boolean).join(" · ") || null;
}

export interface ImageView { url: string; prompt?: string; revised?: string; model?: string; provider?: string }

function imageOf(value: unknown): ImageView | null {
  const record = asRecord(value);
  const url = record && uploadUrl(str(record.asset_id));
  if (!record || !url || record.prompt == null) return null;
  return { url, prompt: str(record.prompt), revised: str(record.revised_prompt), model: str(record.model), provider: str(record.provider) };
}

export function parseGeneratedImage(raw: unknown): ImageView | null {
  return unwrapToolResult(raw, imageOf);
}

export function generatedImageSummary(call: { arguments: unknown; result: unknown; status?: string; error?: boolean }): string | null {
  const view = finishedResult(call, parseGeneratedImage);
  return view?.prompt ? clip(view.prompt, 70) : view ? "Image" : null;
}
