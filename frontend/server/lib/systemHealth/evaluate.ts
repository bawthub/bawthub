/** What an observation means: container, service, HTTP body, provider and history verdicts. Pure. */
import type { OpsContainerState, OpsServiceInstance } from "../opsHealth";
import { newestHistoryChange } from "../monitorCredentials";
import { coerceHealthStatus, worstStatus, type HealthCheckChild, type HealthCheckConfig, type HealthCheckDefinition, type HealthCheckResult, type HealthContainer, type HealthDeliveryItem, type HealthStatus, type ProviderCheckDetail } from "@/lib/systemHealth";
import { formatDurationWords, formatOverdueWords } from "@/lib/dates";
import { DEFAULT_HEALTH_CHECKS, defaultHealthChecks } from "./defaults";

/** `unobserved`: this run learned nothing about the check, so it is neither a failure nor a recovery. */
export type Verdict = { status: HealthStatus; reason: string | null; unobserved?: boolean; advisory?: boolean; children?: HealthCheckChild[]; containers?: HealthContainer[]; provider?: ProviderCheckDetail; lastActivityAt?: string | null };

export function evaluateContainer(state: OpsContainerState | null): Verdict {
  if (!state) return { status: "down", reason: "container not found" };
  if (state.State !== "running") return { status: "down", reason: `container ${state.State}` };
  if (state.Health === "unhealthy") return { status: "down", reason: "healthcheck unhealthy" };
  if (state.Health === "starting") return { status: "degraded", reason: "healthcheck starting" };
  return { status: "ok", reason: null };
}

/**
 * Generic HTTP verdict. Body conventions (both optional):
 *  - `{checks:[{name,status,reason}]}` → child rows; parent = worst child
 *  - top-level boolean fields that are `false` (e.g. voice `stt_up:false`) → down
 */
/** ≤400 chars, keeping the head AND the tail: remediation usually ends a message. */
function clip(text: string, max = 400): string {
  if (text.length <= max) return text;
  const tail = 160;
  return `${text.slice(0, max - tail - 3)}...${text.slice(-tail)}`;
}

/** Health responses are external input; malformed structured rows stay out of the view. */
function deliveryItems(value: unknown): HealthDeliveryItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): HealthDeliveryItem[] => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const item = row as Record<string, unknown>;
    if (typeof item.id !== "string" || !item.id
      || typeof item.status !== "string" || typeof item.target !== "string"
      || typeof item.sender !== "string" || typeof item.wait !== "string"
      || typeof item.detail !== "string" || typeof item.degraded !== "boolean"
      || typeof item.age_seconds !== "number" || !Number.isFinite(item.age_seconds)
      || item.age_seconds < 0) return [];
    return [{
      id: item.id, status: item.status, target: item.target, sender: item.sender,
      task_id: typeof item.task_id === "string" && item.task_id ? item.task_id : null,
      age_seconds: item.age_seconds, wait: item.wait, detail: item.detail,
      degraded: item.degraded,
      ...(typeof item.behind === "string" || item.behind === null ? { behind: item.behind } : {}),
    }];
  });
}

/** The value at a dotted JSON path (`$.a.b.0`), or undefined. */
export function jsonPathValue(body: unknown, path: string): unknown {
  let node: unknown = body;
  for (const key of path.replace(/^\$\./, "").split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** Seconds since a timestamp: ISO string, or epoch seconds/milliseconds. */
function ageSeconds(value: unknown, nowMs: number): number | null {
  let ms: number;
  if (typeof value === "number" && Number.isFinite(value)) ms = value > 1e12 ? value : value * 1000;
  else if (typeof value === "string" && value.trim()) ms = Date.parse(value);
  else return null;
  return Number.isFinite(ms) ? (nowMs - ms) / 1000 : null;
}

/** TASK-1712: the optional assertion and freshness rules on a 2xx body. */
export function evaluateBodyRules(body: unknown, config: HealthCheckConfig, nowMs = Date.now()): Verdict | null {
  if (config.assert) {
    const actual = jsonPathValue(body, config.assert.path);
    if (actual !== config.assert.equals) {
      return { status: "down", reason: clip(`${config.assert.path} is ${actual === undefined ? "missing" : JSON.stringify(actual)}, expected ${JSON.stringify(config.assert.equals)}`) };
    }
  }
  if (config.freshness) {
    const { path, maxAgeSeconds, value: kind = "timestamp" } = config.freshness;
    const raw = jsonPathValue(body, path);
    const age = kind === "age" ? (typeof raw === "number" && Number.isFinite(raw) ? raw : null) : ageSeconds(raw, nowMs);
    if (age === null) return { status: "down", reason: clip(`${path} is ${raw === undefined ? "missing" : "not a " + kind}`) };
    if (age > maxAgeSeconds) return { status: "down", reason: `stale: ${path} is ${formatOverdueWords(age, maxAgeSeconds)} old (max ${formatDurationWords(maxAgeSeconds)})` };
  }
  return null;
}

export function evaluateHttp(httpStatus: number, body: unknown, config: HealthCheckConfig, nowMs = Date.now()): Verdict {
  const statusOk = config.expectStatus ? httpStatus === config.expectStatus : httpStatus >= 200 && httpStatus < 300;
  if (!statusOk) {
    // TASK-1697: a failing service's own explanation (e.g. the stale-Prisma
    // drift message with its fix) is the alert, not just the status code.
    const why = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).error : null;
    const detail = typeof why === "string" && why.trim() ? `: ${clip(why.trim())}` : "";
    return { status: "down", reason: `HTTP ${httpStatus}${detail}` };
  }
  const ruled = evaluateBodyRules(body, config, nowMs);
  if (ruled) return ruled;
  // A row with explicit rules is judged by them, not by stray false fields.
  if (config.assert || config.freshness) return { status: "ok", reason: null };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { status: "ok", reason: null };
  const record = body as Record<string, unknown>;
  if (Array.isArray(record.checks)) {
    const children: HealthCheckChild[] = record.checks
      .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
      .map((c) => ({
        name: String(c.name ?? "check"),
        status: coerceHealthStatus(c.status),
        reason: typeof c.reason === "string" && c.reason ? c.reason : null,
        ...(typeof c.episode === "string" && c.episode ? { episode: clip(c.episode) } : {}),
        ...(c.asleep === true ? { asleep: true } : {}),
        ...(c.name === "deliveries.queue" && Array.isArray(c.items) ? { items: deliveryItems(c.items) } : {}),
        ...(c.name === "deliveries.queue" && typeof c.item_count === "number"
          && Number.isSafeInteger(c.item_count) && c.item_count >= 0 ? { item_count: c.item_count } : {}),
      }));
    const status = worstStatus(children.map((c) => c.status));
    return { status, reason: failingChildren(children), children };
  }
  const falses = Object.entries(record).filter(([, v]) => v === false).map(([k]) => k);
  return falses.length ? { status: "down", reason: falses.join(", ") } : { status: "ok", reason: null };
}

/** A check with parts says which of them are failing. */
export function failingChildren(children: HealthCheckChild[]): string | null {
  return children.filter((child) => child.status !== "ok").map((child) => child.name).join(", ") || null;
}

export function aggregateStatus(results: Pick<HealthCheckResult, "status" | "critical">[]): HealthStatus {
  let status: HealthStatus = "ok";
  for (const r of results) {
    if (r.status === "down" && r.critical) return "down";
    if (r.status !== "ok") status = "degraded";
  }
  return status;
}

/**
 * TASK-1169 S2b verdict for a Compose service. Each instance is good (running,
 * health null or healthy), starting (running, health starting) or bad (not
 * running, unhealthy, or restart-looping). `null` = the fresh inventory did
 * not observe it.
 */
export function evaluateService(instances: OpsServiceInstance[] | null, nowMs = Date.now()): Verdict {
  if (instances === null) return { status: "down", reason: "service not observed" };
  const containers = instances.map(({ name, state, health, startedAt, restartCount }) =>
    ({ name, state, health, startedAt, restartCount }));
  return { ...serviceVerdict(instances, nowMs), containers };
}

/**
 * TASK-3193: status comes only from current state (not running, restarting,
 * exited, unhealthy). A recent auto-restart of a running container is an
 * informational note on an ok row, never the status. A real crash loop
 * (TASK-2475) sits in Docker's restart backoff, so most samples see it
 * "restarting" and it reads as down from current state alone. A recreate
 * resets RestartCount to 0 and is not a restart.
 */
export const RESTART_NOTE_WINDOW_MS = 10 * 60_000;
function restartNote(instances: OpsServiceInstance[], nowMs: number): string | null {
  const recent = instances
    .filter((i) => (i.restartCount ?? 0) > 0 && i.startedAt !== null)
    .map((i) => nowMs - Date.parse(i.startedAt!))
    .filter((ms) => ms >= 0 && ms < RESTART_NOTE_WINDOW_MS);
  if (!recent.length) return null;
  const minutes = Math.floor(Math.min(...recent) / 60_000);
  return minutes < 1 ? "restarted under a minute ago" : `restarted ${minutes} min ago`;
}

function serviceVerdict(instances: OpsServiceInstance[], nowMs: number): Verdict {
  if (!instances.length) return { status: "down", reason: "no instances" };
  const bad = instances.filter((i) => i.state !== "running" || i.health === "unhealthy");
  const starting = instances.filter((i) => i.state === "running" && i.health === "starting");
  const n = instances.length;
  if (!bad.length && !starting.length) return { status: "ok", reason: restartNote(instances, nowMs) };
  if (bad.length === n) {
    if (n > 1) return { status: "down", reason: `${n}/${n} instances down` };
    const [only] = bad;
    return { status: "down", reason: only.state !== "running" ? `container ${only.state}` : "healthcheck unhealthy" };
  }
  const parts = [bad.length ? `${bad.length}/${n} instances down` : null,
    starting.length ? `${starting.length}/${n} healthcheck starting` : null].filter(Boolean);
  return { status: "degraded", reason: parts.join(", ") };
}

export const PROVIDER_CHECK_SLUG_PREFIX = "provider.";

/**
 * A provider's own report → a check verdict. `offline` (a self-hosted server
 * that's switched off) is not an action item, so it stays `ok` with an
 * "Offline" reason; `unconfigured` likewise. Broken credentials are `down`,
 * expiring ones `degraded` and `advisory` (a warning, not a failure). One the
 * report leaves out is unobserved: a list read during a restart can be partial,
 * and a provider that is really gone loses its row (removeGoneProviderChecks).
 */
export function evaluateProvider(entry: ProviderCheckDetail | undefined): Verdict {
  if (!entry) return { status: "ok", reason: "Not reported by llm-bawt", unobserved: true };
  const detail = entry.detail ? `: ${entry.detail}` : "";
  switch (entry.state) {
    case "ok": return { status: "ok", reason: null, provider: entry };
    case "offline": return { status: "ok", reason: `Offline${detail}`, provider: entry };
    case "unconfigured": return { status: "ok", reason: "Not configured", provider: entry };
    // Still working, just expiring: visible, but not an outage (TASK-2679).
    case "warning": return { status: "degraded", advisory: true, reason: entry.detail ?? "credential expiring", provider: entry };
    case "broken": return { status: "down", reason: entry.detail ?? (entry.endpoint ? "server not working" : "credential broken"), provider: entry };
    default: return { status: "degraded", reason: entry.detail ?? "health unknown", provider: entry };
  }
}

/** TASK-3140: the timestamp a freshness rule reads, as ISO; null for age rules or no usable value. */
export function freshnessTimestamp(body: unknown, config: HealthCheckConfig): string | null {
  if (!config.freshness || config.freshness.value === "age") return null;
  // ageSeconds measured from epoch 0 is minus the timestamp in seconds.
  const sinceEpoch = ageSeconds(jsonPathValue(body, config.freshness.path), 0);
  return sinceEpoch === null ? null : new Date(-sinceEpoch * 1000).toISOString();
}

/**
 * TASK-3140: which service check an HTTP check tests from inside. A row
 * gated on a service, an `{llm}` URL (llm-bawt's app) or a URL whose host is
 * a Compose service name belongs to that service's check; anything else
 * (an outside address) stands alone.
 */
export function partOfService(check: Pick<HealthCheckDefinition, "kind" | "target" | "config">, services: Pick<HealthCheckDefinition, "slug" | "target">[]): string | null {
  if (check.kind !== "http") return null;
  const byTarget = (target: string) => services.find((s) => s.target === target)?.slug ?? null;
  if (check.config.requiresService) return byTarget(check.config.requiresService);
  if (check.target.startsWith("{llm}")) return byTarget("llm-bawt.app");
  let host: string;
  try { host = new URL(check.target).hostname; } catch { return null; }
  const matches = services.filter((s) => s.target.slice(s.target.indexOf(".") + 1) === host);
  return matches.length === 1 ? matches[0].slug : null;
}

/** TASK-2458: verdict for a Home Assistant recorder-history probe. */
export function evaluateHaHistory(status: number, body: unknown, history: NonNullable<HealthCheckConfig["haHistory"]>, nowMs: number): Verdict {
  if (status < 200 || status >= 300) return { status: "down", reason: `HTTP ${status}` };
  const newest = newestHistoryChange(body, history.entity);
  if (newest === null) return { status: "down", reason: `no recorded history for ${history.entity}` };
  const age = Math.max(0, Math.round((nowMs - newest) / 1000));
  return age <= history.maxAgeSeconds
    ? { status: "ok", reason: null }
    : { status: "down", reason: `newest recorded change of ${history.entity} is ${formatOverdueWords(age, history.maxAgeSeconds)} old (max ${formatDurationWords(history.maxAgeSeconds)})` };
}

/**
 * Default sleep links, by slug. Kept out of the seeds' config on purpose: the
 * shipped seed shape is what recognises an untouched default row (tenant
 * adoption, retired-default pruning), so it must not change under old rows.
 * Moshi TTS idle-sleeps on purpose (TASK-1678); the voice pipeline says so.
 */
const DEFAULT_SLEEP_REPORTERS: Record<string, { check: string; child: string }> = {
  "voice.tts": { check: "voice.pipeline", child: "tts" },
};

/** The check whose body reports this row asleep on purpose. A row's own config
 * wins; otherwise the default link applies while the row's kind and target are
 * still the shipped default's, so an operator-retargeted row is left alone. */
export function sleepReporter(check: HealthCheckDefinition): { check: string; child: string } | undefined {
  if (check.config.sleepReportedBy) return check.config.sleepReportedBy;
  const link = DEFAULT_SLEEP_REPORTERS[check.slug];
  if (!link) return undefined;
  for (const seeds of [defaultHealthChecks(), DEFAULT_HEALTH_CHECKS]) {
    const seed = seeds.find((s) => s.slug === check.slug);
    if (seed && seed.kind === check.kind && seed.target === check.target) return link;
  }
  return undefined;
}

/**
 * TASK-2327: a row that is not OK only because its service is asleep on
 * purpose reads OK + Asleep, with the reporter's reason. It needs the
 * reporter's own word (`asleep: true` on a healthy child); an unreachable
 * reporter, an old body without `checks`, or a failed wake changes nothing.
 */
export function applySleepReports(results: HealthCheckResult[], definitions: HealthCheckDefinition[]): HealthCheckResult[] {
  const bySlug = new Map(results.map((r) => [r.slug, r]));
  const links = new Map<string, { check: string; child: string }>();
  for (const definition of definitions) {
    const link = sleepReporter(definition);
    if (link) links.set(definition.slug, link);
  }
  return results.map((result) => {
    const link = links.get(result.slug);
    if (!link || result.status === "ok") return result;
    const child = bySlug.get(link.check)?.children?.find((c) => c.name === link.child);
    if (!child?.asleep || child.status !== "ok") return result;
    return { ...result, status: "ok", reason: child.reason ?? "Asleep", asleep: true };
  });
}
