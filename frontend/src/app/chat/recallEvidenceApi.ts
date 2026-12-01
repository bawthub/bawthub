/**
 * TASK-1569: client for the UI-only recall drill-down (`GET /v1/recall/evidence`,
 * llm-bawt TASK-1519).
 *
 * A recall returns a few quotes; this lists the records it actually read,
 * fetched only when someone opens a coverage chip, so the bot-facing payload
 * never grows (TASK-1555). The server re-applies current policy on every read:
 * private bots never appear and withheld records stay a count.
 */

export interface EvidenceEntry {
  source: string;
  id: string;
  sourceBot?: string;
  sessionId?: string;
  at?: string;
  speaker?: string;
  admitted: boolean;
  cited: boolean;
  /** False when the record no longer passes its source's access rules. */
  available: boolean;
  snippet?: string;
  /** More text exists past the snippet. */
  more: boolean;
  /** Tasks only. */
  title?: string;
  status?: string;
}

export interface EvidencePage {
  source: string;
  recorded: number;
  withheldNow: number;
  total: number;
  offset: number;
  limit: number;
  entries: EvidenceEntry[];
  /** Entries the ledger dropped at its size ceiling. */
  omitted: number;
}

export interface EvidenceSummary {
  sources: Record<string, { recorded: number; withheldNow: number }>;
  cited: EvidenceEntry[];
  omitted: number;
}

export const EVIDENCE_PAGE_SIZE = 20;
export const EVIDENCE_UNAVAILABLE = "Record list unavailable (older recall or expired)";

/** 404: the ledger has no list for this handle, owner or policy. */
export class EvidenceUnavailableError extends Error {
  constructor() {
    super(EVIDENCE_UNAVAILABLE);
    this.name = "EvidenceUnavailableError";
  }
}

/** 401, 403 or any other 4xx: the read may have been refused. */
export class EvidenceRefusedError extends Error {
  constructor(status: number) {
    super(`Couldn't load the record list (${status})`);
    this.name = "EvidenceRefusedError";
  }
}

/**
 * A failure that says nothing about access: the network or the server (5xx).
 * Every other failure, including a 401/403, may be a refusal.
 */
export class EvidenceTransientError extends Error {
  constructor(cause: string) {
    super(`Couldn't load the record list (${cause})`);
    this.name = "EvidenceTransientError";
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export function parseEvidenceEntry(value: unknown): EvidenceEntry | null {
  const raw = record(value);
  const source = text(raw?.source);
  const id = raw?.id == null ? undefined : String(raw.id);
  if (!raw || !source || !id) return null;
  return {
    source,
    id,
    sourceBot: text(raw.source_bot),
    sessionId: text(raw.session_id),
    at: text(raw.at),
    speaker: text(raw.speaker),
    admitted: raw.admitted === true,
    cited: raw.cited === true,
    // Summary entries carry no availability; they are cited, so readable.
    available: raw.available !== false,
    snippet: typeof raw.snippet === "string" ? raw.snippet : undefined,
    more: raw.more === true,
    title: text(raw.title),
    status: text(raw.status),
  };
}

function entries(value: unknown): EvidenceEntry[] {
  return Array.isArray(value) ? value.map(parseEvidenceEntry).filter((item): item is EvidenceEntry => item !== null) : [];
}

export function parseEvidencePage(value: unknown): EvidencePage {
  const raw = record(value);
  const source = text(raw?.source);
  if (!raw || !source || !Array.isArray(raw.entries)) throw new Error("Invalid record list");
  return {
    source,
    recorded: count(raw.recorded),
    withheldNow: count(raw.withheld_now),
    total: count(raw.total),
    offset: count(raw.offset),
    limit: count(raw.limit) || EVIDENCE_PAGE_SIZE,
    entries: entries(raw.entries),
    omitted: count(raw.omitted),
  };
}

export function parseEvidenceSummary(value: unknown): EvidenceSummary {
  const raw = record(value);
  if (!raw || !Array.isArray(raw.cited)) throw new Error("Invalid record summary");
  const sources: EvidenceSummary["sources"] = {};
  for (const [source, counts] of Object.entries(record(raw.sources) ?? {})) {
    const item = record(counts);
    if (item) sources[source] = { recorded: count(item.recorded), withheldNow: count(item.withheld_now) };
  }
  return { sources, cited: entries(raw.cited), omitted: count(raw.omitted) };
}

export interface EvidenceQuery {
  handle: string;
  botId: string;
  userId: string;
  /** Omit for the summary. */
  source?: string;
  offset?: number;
  limit?: number;
}

export function recallEvidenceUrl({ handle, botId, userId, source, offset, limit }: EvidenceQuery): string {
  const params = new URLSearchParams({ handle, bot_id: botId, user_id: userId });
  if (source) {
    params.set("source", source);
    params.set("offset", String(offset ?? 0));
    params.set("limit", String(limit ?? EVIDENCE_PAGE_SIZE));
  }
  return `/api/chat/proxy/v1/recall/evidence?${params.toString()}`;
}

async function getJson(query: EvidenceQuery, signal?: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(recallEvidenceUrl(query), { signal, cache: "no-store" });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new EvidenceTransientError("network");
  }
  if (response.status === 404) throw new EvidenceUnavailableError();
  if (response.status >= 500) throw new EvidenceTransientError(String(response.status));
  if (!response.ok) throw new EvidenceRefusedError(response.status);
  return response.json();
}

export async function fetchEvidencePage(query: EvidenceQuery & { source: string }, signal?: AbortSignal): Promise<EvidencePage> {
  return parseEvidencePage(await getJson(query, signal));
}

export async function fetchEvidenceSummary(query: Omit<EvidenceQuery, "source">, signal?: AbortSignal): Promise<EvidenceSummary> {
  return parseEvidenceSummary(await getJson(query, signal));
}

/** `<source>:<id>` key shared by findings and ledger entries. */
export function evidenceKey(source: string, id: string): string {
  return `${source}:${id}`;
}
