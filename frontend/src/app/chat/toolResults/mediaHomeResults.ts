/**
 * Media library, home audio and profile results (TASK-2622): Sonarr/Radarr/
 * SABnzbd views from media_*, speaker and announcement views from
 * home_audio_* and profile replies. React-free.
 *
 * A top-level `{error}` (a tool that failed without raising) is not parsed,
 * so those calls keep the generic body.
 */

import { lookAtFullText } from "@/lib/lookAt";
import { asRecord, clip, finishedResult, humanize, num, plural, records, str, toolArgs, unwrapToolResult, type Json } from "./parse";
import { uploadUrl } from "./webMediaResults";

type Call = { name: string; arguments: unknown; result: unknown; status?: string; error?: boolean };

function okRecord(value: unknown): Json | null {
  const record = asRecord(value);
  return record && record.error == null ? record : null;
}

/** Per-service failures a media tool reports beside its partial data. */
function serviceErrors(record: Json): { service: string; error: string }[] {
  return Object.entries(asRecord(record.errors) ?? {})
    .map(([service, error]) => ({ service, error: str(error) ?? "" }))
    .filter((item) => item.error);
}

/* ─── Media lookup and pipeline ─────────────────────────── */

export interface TitleRow {
  kind?: string;
  title: string;
  year?: number;
  inLibrary?: boolean;
  monitored?: boolean;
  status?: string;
  runtime?: number;
  /** Network for series, studio for movies. */
  maker?: string;
  seasons?: number;
  overview?: string;
}

function titleOf(raw: Json): TitleRow | null {
  const title = str(raw.title);
  if (!title) return null;
  return {
    kind: str(raw.kind), title, year: num(raw.year),
    inLibrary: typeof raw.in_library === "boolean" ? raw.in_library : undefined,
    monitored: typeof raw.monitored === "boolean" ? raw.monitored : undefined,
    status: str(raw.status), runtime: num(raw.runtime) || undefined,
    maker: str(raw.network) ?? str(raw.studio), seasons: num(raw.seasons) || undefined, overview: str(raw.overview),
  };
}

function titles(value: unknown): TitleRow[] {
  return records(value).map(titleOf).filter((row): row is TitleRow => row !== null);
}

export interface LookupView { query?: string; results: TitleRow[]; errors: { service: string; error: string }[] }

function lookupOf(value: unknown): LookupView | null {
  const record = okRecord(value);
  if (!record || !Array.isArray(record.results) || record.providers !== undefined) return null;
  // Every result row carries a kind; web search rows do not.
  if (records(record.results).some((row) => row.kind !== "movie" && row.kind !== "series")) return null;
  return { query: str(record.query), results: titles(record.results), errors: serviceErrors(record) };
}

export function parseMediaLookup(raw: unknown): LookupView | null {
  return unwrapToolResult(raw, lookupOf);
}

export function mediaLookupSummary(call: Call): string | null {
  const view = finishedResult(call, parseMediaLookup);
  if (!view) return null;
  const query = view.query ?? str(toolArgs(call.arguments).query);
  const count = view.results.length ? plural(view.results.length, "match", "matches") : "No matches";
  return query ? `${count} for “${clip(query, 60)}”` : count;
}

export interface QueueRow {
  title: string;
  /** Series or movie name, when the release title is a file name. */
  show?: string;
  status?: string;
  /** Sonarr/Radarr tracked state, e.g. importPending. */
  state?: string;
  warning: boolean;
  progress?: number;
  sizeMb?: number;
  timeLeft?: string;
}

function queueRowOf(raw: Json): QueueRow | null {
  const title = str(raw.title);
  if (!title) return null;
  const size = num(raw.size_mb);
  return {
    title, show: str(raw.series_title) ?? str(raw.movie_title), status: str(raw.status), state: str(raw.tracked_state),
    warning: raw.tracked_status === "warning" || raw.tracked_status === "error",
    progress: num(raw.progress_pct) ?? num(raw.percentage), sizeMb: size || undefined, timeLeft: str(raw.timeleft),
  };
}

export interface HistoryRow { title: string; event?: string; date?: string; quality?: string; source?: string }

function historyRowOf(raw: Json, source?: string): HistoryRow | null {
  const title = str(raw.title) ?? str(raw.source_title);
  if (!title) return null;
  return { title, event: str(raw.event) ?? str(raw.eventType), date: str(raw.date), quality: str(raw.quality), source: str(raw.source) ?? source };
}

export interface PipelineView {
  query?: string;
  stage?: string;
  library: TitleRow[];
  queue: QueueRow[];
  history: HistoryRow[];
  errors: { service: string; error: string }[];
}

function pipelineOf(value: unknown): PipelineView | null {
  const record = okRecord(value);
  if (!record || !Array.isArray(record.library) || typeof record.stage !== "string") return null;
  const queue = Object.values(asRecord(record.queue) ?? {}).flatMap((items) => records(items).map(queueRowOf));
  return {
    query: str(record.query), stage: str(record.stage), library: titles(record.library),
    queue: queue.filter((row): row is QueueRow => row !== null),
    history: records(record.recent_history).map((row) => historyRowOf(row)).filter((row): row is HistoryRow => row !== null),
    errors: serviceErrors(record),
  };
}

export function parseMediaPipeline(raw: unknown): PipelineView | null {
  return unwrapToolResult(raw, pipelineOf);
}

/** `in_library` → "In library"; the stage is the pipeline's one-word answer. */
export function stageLabel(stage: string | undefined): string | undefined {
  if (!stage) return undefined;
  const known: Record<string, string> = {
    in_library: "In library", downloading_in_sab: "Downloading", queued_in_arr: "Queued", in_flight: "In flight", not_found: "Not found",
  };
  return known[stage] ?? humanize(stage);
}

export function mediaPipelineSummary(call: Call): string | null {
  const view = finishedResult(call, parseMediaPipeline);
  if (!view) return null;
  const title = view.library[0]?.title ?? view.query ?? str(toolArgs(call.arguments).query);
  return [stageLabel(view.stage), title].filter(Boolean).join(" · ") || null;
}

/* ─── Queue, history and library stats ──────────────────── */

export interface ServiceQueue { service: string; total: number; rows: QueueRow[] }
export interface QueueView { services: ServiceQueue[]; errors: { service: string; error: string }[] }

const SERVICE_LABEL: Record<string, string> = { sonarr: "Series", radarr: "Movies", sabnzbd: "Downloader" };
export const serviceLabel = (service: string) => SERVICE_LABEL[service] ?? humanize(service);

function queueOf(value: unknown): QueueView | null {
  const record = okRecord(value);
  if (!record || !("sonarr" in record || "radarr" in record)) return null;
  const services: ServiceQueue[] = [];
  for (const service of ["sonarr", "radarr", "sabnzbd"]) {
    const entry = asRecord(record[service]);
    if (!entry) continue;
    if (!Array.isArray(entry.items)) return null;
    const rows = records(entry.items).map(queueRowOf).filter((row): row is QueueRow => row !== null);
    services.push({ service, total: num(entry.total) ?? rows.length, rows });
  }
  return services.length || serviceErrors(record).length ? { services, errors: serviceErrors(record) } : null;
}

export function parseMediaQueue(raw: unknown): QueueView | null {
  return unwrapToolResult(raw, queueOf);
}

export function mediaQueueSummary(call: Call): string | null {
  const view = finishedResult(call, parseMediaQueue);
  if (!view) return null;
  // Sonarr/Radarr items are usually also downloader jobs; count the downloader only when it stands alone.
  const arr = view.services.filter((item) => item.service !== "sabnzbd").reduce((sum, item) => sum + item.total, 0);
  const downloader = view.services.find((item) => item.service === "sabnzbd")?.total ?? 0;
  const failed = view.errors.map((item) => serviceLabel(item.service).toLowerCase());
  const checked = arr ? `${plural(arr, "download")} queued` : downloader ? `${plural(downloader, "download")} in the downloader` : failed.length ? null : "Nothing queued";
  const unchecked = failed.length ? `couldn't check ${failed.join(", ")}` : null;
  const line = [checked, unchecked].filter(Boolean).join(" · ");
  return line ? line.charAt(0).toUpperCase() + line.slice(1) : null;
}

export interface HistoryView { rows: HistoryRow[]; errors: { service: string; error: string }[] }

function historyOf(value: unknown): HistoryView | null {
  const record = okRecord(value);
  if (!record || !("sonarr" in record || "radarr" in record) || "library" in record) return null;
  const rows: HistoryRow[] = [];
  for (const service of ["sonarr", "radarr"]) {
    const items = record[service];
    if (items == null) continue;
    if (!Array.isArray(items)) return null;
    for (const item of records(items)) {
      const row = historyRowOf(item, service);
      if (row) rows.push(row);
    }
  }
  rows.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  return { rows, errors: serviceErrors(record) };
}

export function parseMediaHistory(raw: unknown): HistoryView | null {
  return unwrapToolResult(raw, historyOf);
}

export function mediaHistorySummary(call: Call): string | null {
  const view = finishedResult(call, parseMediaHistory);
  if (!view) return null;
  return view.rows.length ? plural(view.rows.length, "event") : "No history";
}

export interface StatsView {
  series?: Json;
  movies?: Json;
  downloader?: Json;
  errors: { service: string; error: string }[];
}

function statsOf(value: unknown): StatsView | null {
  const record = okRecord(value);
  const series = asRecord(record?.series) ?? undefined;
  const movies = asRecord(record?.movies) ?? undefined;
  if (!record || (num(series?.total) == null && num(movies?.total) == null)) return null;
  return { series, movies, downloader: asRecord(record.sabnzbd) ?? undefined, errors: serviceErrors(record) };
}

export function parseMediaStats(raw: unknown): StatsView | null {
  return unwrapToolResult(raw, statsOf);
}

export function mediaStatsSummary(call: Call): string | null {
  const view = finishedResult(call, parseMediaStats);
  if (!view) return null;
  const series = num(view.series?.total);
  const movies = num(view.movies?.total);
  return [series != null ? `${series} series` : null, movies != null ? plural(movies, "movie") : null].filter(Boolean).join(" · ");
}

export interface AddedView { title: string; year?: number; kind?: string; already: boolean; profile?: string; message?: string }

function addedOf(value: unknown): AddedView | null {
  const record = okRecord(value);
  const title = str(record?.title);
  if (!record || record.success !== true || !title) return null;
  return { title, year: num(record.year), kind: str(record.kind), already: record.already_in_library === true, profile: str(record.profile), message: str(record.message) };
}

export function parseMediaAdd(raw: unknown): AddedView | null {
  return unwrapToolResult(raw, addedOf);
}

export function mediaAddSummary(call: Call): string | null {
  const view = finishedResult(call, parseMediaAdd);
  if (!view) return null;
  const name = view.year ? `${view.title} (${view.year})` : view.title;
  return view.already ? `Already in library: ${clip(name, 60)}` : `Added ${clip(name, 60)}`;
}

/* ─── Home audio ────────────────────────────────────────── */

export interface SpeakerRow { id: string; name: string; state?: string }

function speakersOf(value: unknown): SpeakerRow[] | null {
  const record = okRecord(value);
  if (!record || !Array.isArray(record.devices)) return null;
  return records(record.devices).flatMap((raw) => {
    const id = str(raw.entity_id);
    return id ? [{ id, name: str(raw.name) ?? id, state: str(raw.state) }] : [];
  });
}

export function parseSpeakers(raw: unknown): SpeakerRow[] | null {
  return unwrapToolResult(raw, speakersOf);
}

export function speakersSummary(call: Call): string | null {
  const rows = finishedResult(call, parseSpeakers);
  return rows ? (rows.length ? plural(rows.length, "speaker") : "No speakers") : null;
}

export interface AnnouncementView { status: string; target?: string; text?: string; voice?: string; audio?: string; error?: string }

/** `media_player.sunroom_display` → "Sunroom display". */
export function speakerName(entity: string | undefined): string | undefined {
  return entity ? humanize(entity.replace(/^media_player\./, "")) : undefined;
}

function announcementOf(value: unknown): AnnouncementView | null {
  const record = okRecord(value);
  const status = str(record?.status);
  const request = asRecord(record?.request);
  if (!record || !status || !request || !str(record.id)) return null;
  return {
    status, target: str(request.target), text: str(request.text), voice: str(request.voice),
    audio: uploadUrl(str(record.asset_id)), error: str(record.error),
  };
}

export function parseAnnouncement(raw: unknown): AnnouncementView | null {
  return unwrapToolResult(raw, announcementOf);
}

export function announcementSummary(call: Call): string | null {
  const view = finishedResult(call, parseAnnouncement);
  if (!view) return null;
  const speaker = speakerName(view.target);
  return [humanize(view.status), speaker ? `on ${speaker}` : null].filter(Boolean).join(" ");
}

/* ─── Profile ───────────────────────────────────────── */

/** JSON-looking text, unless it is a profile attribute line (`[category] key: value`). */
function isJsonText(text: string): boolean {
  return /^[[{]/.test(text) && !/^\[[\w .-]+\] \S/.test(text);
}

/** Profile replies are one sentence (`Set [preference] key = value`, `Deleted: True`) or attribute lines. */
function profileReplyOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  // JSON text is unwrapped instead; a Python-repr content dump is not a reply.
  // TASK-3342: list/get lines start "[category] key: value", which is not JSON.
  if (!text || /^content=\[/.test(text) || isJsonText(text)) return null;
  return text;
}

export function parseProfileReply(raw: unknown): string | null {
  return unwrapToolResult(raw, profileReplyOf);
}

/** `Set [category] key = value`: the write the reply confirms (TASK-3605). */
export function profileWrite(reply: string): { category: string; key: string; value: string } | null {
  const match = /^Set \[([^\]]+)\] (\S+) = ([\s\S]*)$/.exec(reply);
  return match ? { category: match[1], key: match[2], value: match[3] } : null;
}

export function profileSummary(call: Call): string | null {
  const reply = finishedResult(call, parseProfileReply);
  if (!reply) return null;
  const write = profileWrite(reply);
  return write ? `Saved ${write.category} · ${write.key.replace(/_/g, " ")}` : clip(reply.split("\n")[0], 90);
}


// TASK-3551: the homepage "Look at" list (`home_look_at`): active lines with
// their app links, plus recently dismissed ones.
export interface LookAtRow { id: string; text: string; link?: string; setBy?: string; at?: string }
export interface LookAtView { items: LookAtRow[]; dismissed: LookAtRow[] }

function lookAtRows(value: unknown, at: "setAt" | "dismissedAt"): LookAtRow[] {
  return records(value).flatMap((raw, index) => {
    const text = lookAtFullText(raw);
    return text ? [{ id: str(raw.id) ?? String(index), text, link: str(raw.link), setBy: str(raw.setBy), at: str(raw[at]) }] : [];
  });
}

function lookAtOf(value: unknown): LookAtView | null {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.items) || "error" in record) return null;
  return { items: lookAtRows(record.items, "setAt"), dismissed: lookAtRows(record.dismissed, "dismissedAt") };
}

export function parseLookAt(raw: unknown): LookAtView | null {
  return unwrapToolResult(raw, lookAtOf);
}

export function lookAtSummary(call: Call): string | null {
  const view = finishedResult(call, parseLookAt);
  if (!view) return null;
  const wrote = Array.isArray(toolArgs(call.arguments).items);
  const count = view.items.length ? plural(view.items.length, "item") : "Empty";
  return wrote ? `Set · ${count}` : count;
}
