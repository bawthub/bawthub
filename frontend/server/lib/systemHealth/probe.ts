/** Going to look: one check's observation, over ops, HTTP or the database. */
import { prisma } from "../prisma";
import { OpsHealthClient } from "../opsHealth";
import { llmFetch } from "../llmFetch";
import { resolveLlmUrl } from "../llmUrl";
import { observeHeartbeat } from "../monitorHeartbeat";
import { observeAlert } from "../monitorAlert";
import { forgetMonitorCredential, historyPath, monitorCredential, newestHistoryChange } from "../monitorCredentials";
import { HEALTH_TIMEOUT_DEFAULT_MS, type HealthCheckDefinition, type ProviderCheckDetail } from "@/lib/systemHealth";
import { computerStarved } from "./computerMemory";
import { type Verdict, evaluateContainer, evaluateHttp, evaluateService, evaluateProvider, freshnessTimestamp, evaluateHaHistory } from "./evaluate";

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** Missing observation is NOT evidence that a monitored service is down. */
export async function observeService(ops: OpsHealthClient, id: string, timeoutMs: number): Promise<Verdict> {
  try {
    return evaluateService(await withTimeout(ops.service(id), timeoutMs));
  } catch (error) {
    return { status: "degraded", reason: `Service observation unavailable: ${error instanceof Error ? error.message : "ops health unavailable"}` };
  }
}

/** Missing observation is NOT evidence that a monitored container is down. */
export async function observeContainer(ops: OpsHealthClient, target: string, timeoutMs: number): Promise<Verdict> {
  try {
    return evaluateContainer(await withTimeout(ops.container(target), timeoutMs));
  } catch (error) {
    return { status: "degraded", reason: `Container observation unavailable: ${error instanceof Error ? error.message : "ops health unavailable"}` };
  }
}

function providerEntry(value: unknown): ProviderCheckDetail | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.state !== "string") return null;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const text = (x: unknown) => (typeof x === "string" ? x : null);
  return {
    id: v.id, label: text(v.label) ?? v.id, state: v.state as ProviderCheckDetail["state"],
    detail: text(v.detail), expires_at: num(v.expires_at), last_refresh_at: num(v.last_refresh_at),
    fix: text(v.fix), endpoint: v.endpoint === true,
    category: text(v.category), description: text(v.description),
    credential_help: text(v.credential_help), setup_url: text(v.setup_url),
  };
}

/** `complete`: llm-bawt vouches that this is every provider and account, so an id missing from it no longer exists. */
export type ProviderReport = { providers: Map<string, ProviderCheckDetail>; complete: boolean };

/** One GET {llm}/v1/providers/health per run, shared by every provider row. */
export async function fetchProviderHealth(timeoutMs = HEALTH_TIMEOUT_DEFAULT_MS): Promise<ProviderReport> {
  const response = await llmFetch(null, "/v1/providers/health", { timeoutMs });
  if (!response.ok) throw new Error(`llm-bawt provider health HTTP ${response.status}`);
  return providerReport(await response.json());
}

/** An entry we can't read leaves the report incomplete: that provider exists. */
export function providerReport(body: unknown): ProviderReport {
  const { providers: listed, complete } = (body ?? {}) as { providers?: unknown; complete?: unknown };
  const entries = (Array.isArray(listed) ? listed : []).map(providerEntry);
  const readable = entries.filter((entry) => entry !== null);
  return {
    providers: new Map(readable.map((entry) => [entry.id, entry])),
    complete: complete === true && readable.length > 0 && readable.length === entries.length,
  };
}

/** Failures that only say no answer came in time, which this computer can cause by itself. */
const NO_ANSWER = new Set(["timed out", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

/** A request that failed. No answer while this computer is stuck says nothing about the other end (TASK-5062). */
function unreachable(failure: string, starved: () => boolean): Verdict {
  if (NO_ANSWER.has(failure) && starved()) {
    return { status: "ok", reason: "Not checked: this computer is out of memory", unobserved: true };
  }
  return { status: "down", reason: `unreachable (${failure})` };
}

/** One check's verdict. Exported for tests. */
export async function runOne(check: HealthCheckDefinition, ops: OpsHealthClient, providers: () => Promise<ProviderReport>, starved = computerStarved): Promise<Verdict> {
  const timeoutMs = check.config.timeoutMs ?? HEALTH_TIMEOUT_DEFAULT_MS;
  if (check.kind === "provider") {
    try {
      return evaluateProvider((await providers()).providers.get(check.target));
    } catch (error) {
      // llm-bawt itself being down is reported once, by its own check; don't
      // invent one outage per provider row, nor end one that is open.
      return { status: "ok", reason: `Provider health unavailable: ${fetchFailure(error)}`, unobserved: true };
    }
  }
  if (check.kind === "service") return observeService(ops, check.target, timeoutMs);
  // Legacy exact-container-name target (TASK-1173 removes the kind).
  if (check.kind === "docker") return observeContainer(ops, check.target, timeoutMs);
  if (check.kind === "heartbeat") return observeHeartbeat(check.id, check.config);
  if (check.kind === "alert") return observeAlert(check.target, check.config);
  const url = check.target.startsWith("{llm}")
    ? `${(await resolveLlmUrl()).replace(/\/+$/, "")}${check.target.slice("{llm}".length)}`
    : check.target;
  const history = check.config.haHistory;
  const nowMs = Date.now();
  const probeUrl = history ? `${url.replace(/\/+$/, "")}${historyPath(history.entity, nowMs, history.windowSeconds ?? 3600)}` : url;
  const headers: Record<string, string> = {};
  if (check.config.bearerSecret) {
    try {
      headers.Authorization = `Bearer ${await monitorCredential(check.config.bearerSecret)}`;
    } catch (error) {
      return { status: "down", reason: `credential unavailable (${error instanceof Error ? error.message : "unknown"})` };
    }
  }
  const probe = await fetchProbe(probeUrl, headers, timeoutMs, fetch, starved);
  if (!probe.ok) return probe.verdict;
  const { response } = probe;
  if ((response.status === 401 || response.status === 403) && check.config.bearerSecret) forgetMonitorCredential(check.config.bearerSecret);
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    return unreachable(safeFetchFailure(error), starved);
  }
  const body = parseJsonOrNull(text);
  if (history) {
    const newest = newestHistoryChange(body, history.entity);
    return { ...evaluateHaHistory(response.status, body, history, nowMs), lastActivityAt: newest === null ? null : new Date(newest).toISOString() };
  }
  return { ...evaluateHttp(response.status, body, check.config), lastActivityAt: freshnessTimestamp(body, check.config) };
}

/**
 * TASK-2458: one HTTP probe. Ordinary checks keep fetch's default redirect
 * following. A request carrying a credential refuses redirects (so it never
 * forwards the header elsewhere) and reports failures only by timeout or
 * socket code: fetch errors can embed a rejected header value verbatim.
 * Tagged result: the server's fetch is undici's, whose Response is not the
 * global class, so callers must not tell outcomes apart with instanceof.
 */
export type ProbeResult = { ok: true; response: Response } | { ok: false; verdict: Verdict };

export async function fetchProbe(url: string, headers: Record<string, string>, timeoutMs: number, fetchImpl: typeof fetch = fetch, starved = computerStarved): Promise<ProbeResult> {
  const authenticated = Object.keys(headers).length > 0;
  try {
    const response = await fetchImpl(url, {
      cache: "no-store", headers, signal: AbortSignal.timeout(timeoutMs), ...(authenticated ? { redirect: "error" as const } : {}),
    });
    return { ok: true, response };
  } catch (error) {
    return { ok: false, verdict: unreachable(authenticated ? safeFetchFailure(error) : fetchFailure(error), starved) };
  }
}

/** A fetch failure description that never includes error text. */
function safeFetchFailure(error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError") return "timed out";
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : "request failed";
}

/** "fetch failed" says nothing; name the socket error (ECONNREFUSED, timeout…). */
export function fetchFailure(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === "TimeoutError") return "timed out";
  const cause = (error as { cause?: { code?: unknown; message?: unknown } }).cause;
  if (cause && typeof cause.code === "string") return cause.code;
  if (cause && typeof cause.message === "string") return cause.message;
  return error.message;
}

function parseJsonOrNull(text: string): unknown {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/** The one BawtHub DB liveness probe — shared by GET /api/health (container healthcheck) and the aggregate. Returns latency ms; throws on failure. */
export async function pingDatabase(timeoutMs = HEALTH_TIMEOUT_DEFAULT_MS): Promise<number> {
  const started = performance.now();
  await withTimeout(prisma.$queryRaw`SELECT 1`, timeoutMs);
  return Math.round(performance.now() - started);
}
