/**
 * System health contract (TASK-1157) — shared by the Hono aggregator
 * (`server/lib/systemHealth/`) and Settings → System. Client-safe:
 * no server imports.
 */

export type HealthStatus = "ok" | "degraded" | "down";
/**
 * `service`: a Compose service `<project>.<service>` observed through the ops
 * health API (TASK-1169 S2b). `docker` is the legacy exact-container-name
 * target, kept as bounded compatibility until TASK-1173 removes it.
 */
export type HealthCheckKind = "service" | "http" | "docker" | "provider" | "heartbeat" | "alert";
export const HEALTH_CHECK_KINDS: readonly HealthCheckKind[] = ["service", "http", "docker", "provider", "heartbeat", "alert"];
/** TASK-1712: heartbeat period bounds (seconds). */
export const HEARTBEAT_PERIOD_MIN_S = 60;
export const HEARTBEAT_PERIOD_MAX_S = 7 * 86_400;

/**
 * `provider` (TASK-2104): an llm-bawt provider account (target = provider id)
 * from GET /v1/providers/health. Rows are synced for configured providers;
 * `critical` off keeps one out of Home → Needs you and the nav chip.
 */
export type ProviderHealthState = "ok" | "warning" | "broken" | "offline" | "unconfigured" | "unknown";
export interface ProviderCheckDetail {
  id: string;
  label: string;
  /** "offline": a self-hosted server didn't answer (e.g. its machine is off). Never a credential problem. */
  state: ProviderHealthState;
  detail: string | null;
  /** epoch ms — when the current access token dies */
  expires_at: number | null;
  /** epoch ms — last successful credential refresh */
  last_refresh_at: number | null;
  /** recovery action: "reconnect" | "cli" */
  fix: string | null;
  /** Server-URL provider: its failures are never described as a credential. */
  endpoint: boolean;
  /** TASK-2728, sent only while the credential needs attention: its Settings
   *  group, what it is for, how to make a new one and where to do that. */
  category?: string | null;
  description?: string | null;
  credential_help?: string | null;
  setup_url?: string | null;
}
export const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const HEALTH_RANK: Record<HealthStatus, number> = { ok: 0, degraded: 1, down: 2 };

export function worstStatus(statuses: Iterable<HealthStatus>): HealthStatus {
  let worst: HealthStatus = "ok";
  for (const status of statuses) if (HEALTH_RANK[status] > HEALTH_RANK[worst]) worst = status;
  return worst;
}

export function coerceHealthStatus(value: unknown): HealthStatus {
  return value === "ok" || value === "degraded" || value === "down" ? value : "degraded";
}

// `type`, not `interface`: must stay assignable to Prisma's Json input type.
export type HealthCheckConfig = {
  /** Exact HTTP status expected; default = any 2xx. */
  expectStatus?: number;
  timeoutMs?: number;
  /**
   * TASK-1697: run only while this Compose service (`<project>.<service>`) is
   * deployed; an install without it skips the check instead of alarming.
   */
  requiresService?: string;
  /**
   * TASK-2327: another check whose body reports this service asleep on
   * purpose (a `checks` child with `asleep: true`). While it does, this row
   * reads Asleep instead of Down; without that report it keeps its own verdict.
   */
  sleepReportedBy?: { check: string; child: string };
  /** TASK-1712 (http): the JSON body value at `path` must equal `equals`. */
  assert?: { path: string; equals: string | number | boolean };
  /**
   * TASK-1712 (http): the JSON body value at `path` is a timestamp (ISO
   * string, or epoch seconds/milliseconds) no older than `maxAgeSeconds`, or,
   * with `value: "age"`, an age in seconds no larger than it.
   */
  freshness?: { path: string; maxAgeSeconds: number; value?: "timestamp" | "age" };
  /**
   * TASK-1712 (heartbeat): a ping is expected every `periodSeconds`; the row
   * goes down once none arrived for period + grace (default 10%, at least 60 s).
   */
  heartbeat?: { periodSeconds: number; graceSeconds?: number };
  /**
   * TASK-1712: who is woken when this check's outage opens, is still open
   * after 12 h, and ends: a named `bot`, or any bot holding `capability`.
   * `user` is the conversation the notice lands in.
   */
  wake?: { bot?: string; capability?: string; user: string; runbook?: string };
  /** TASK-1712: probe at most this often (seconds, at least 60); default every run. */
  intervalSeconds?: number;
  /** TASK-1712: consecutive failures before a monitor goes down (default 3). */
  failAfter?: number;
  /** TASK-1712: consecutive successes before it comes back up (default 2). */
  recoverAfter?: number;
  /**
   * TASK-2458 (alert): the Grafana alert named by the row's target, as
   * delivered to `user`'s bell; optionally only these fingerprints.
   */
  alert?: { user: string; fingerprints?: string[] };
  /**
   * TASK-2458 (http): send `Authorization: Bearer` with llm-bawt's named
   * secret `monitor/<bearerSecret>`; the row holds only the name.
   */
  bearerSecret?: string;
  /**
   * TASK-2458 (http): the target is a Home Assistant base URL; the newest
   * recorded change of `entity` within `windowSeconds` (default 3600) must be
   * no older than `maxAgeSeconds`. History comes from the recorder database,
   * so this proves recent committed writes.
   */
  haHistory?: { entity: string; maxAgeSeconds: number; windowSeconds?: number };
  /** TASK-1712: until this instant failures neither open an outage nor wake anyone. */
  mutedUntil?: string;
  /** TASK-1712: a weekly window (local `start`–`end` on `days`, 0 = Sunday) silenced like a mute. */
  maintenance?: MaintenanceWindow;
};

export type MaintenanceWindow = { days: number[]; start: string; end: string; timeZone?: string };

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function localParts(now: Date, timeZone: string | undefined): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { day, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** Whether `now` falls in the window; an overnight window (end ≤ start) belongs to the day it starts. */
export function inMaintenance(w: MaintenanceWindow, now: Date): boolean {
  const { day, minutes } = localParts(now, w.timeZone);
  const start = toMinutes(w.start), end = toMinutes(w.end);
  if (end > start) return w.days.includes(day) && minutes >= start && minutes < end;
  return (w.days.includes(day) && minutes >= start) || (w.days.includes((day + 6) % 7) && minutes < end);
}

/** Muted or in maintenance: failures don't open outages and nobody is woken. */
export function monitorSilenced(config: Pick<HealthCheckConfig, "mutedUntil" | "maintenance">, now: Date): boolean {
  if (config.mutedUntil && Date.parse(config.mutedUntil) > now.getTime()) return true;
  return !!config.maintenance && inMaintenance(config.maintenance, now);
}

/** `a.b.0.c`, optionally `$.`-prefixed: a dotted path into a JSON body. */
export const JSON_PATH_RE = /^(\$\.)?[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){0,15}$/;
export const MONITOR_INTERVAL_MIN_S = 60;
export const MONITOR_INTERVAL_MAX_S = 86_400;

/** A configured check (DB row as served to the editor). */
export interface HealthCheckDefinition {
  id: string;
  slug: string;
  name: string;
  group: string;
  kind: HealthCheckKind;
  /** service: `<project>.<service>`. docker (legacy): container name. http: URL; `{llm}` expands to the llm-bawt base URL. */
  target: string;
  config: HealthCheckConfig;
  enabled: boolean;
  critical: boolean;
  position: number;
}

/** Named delivery waits reported by llm-bawt's deliveries.queue check. */
export interface HealthDeliveryItem {
  id: string;
  status: string;
  target: string;
  sender: string;
  task_id: string | null;
  age_seconds: number;
  /** Open string so newer producer wait categories remain readable. */
  wait: string;
  detail: string;
  degraded: boolean;
  behind?: string | null;
}

export interface HealthCheckChild {
  name: string;
  status: HealthStatus;
  reason: string | null;
  /** Opaque key of this child's current episode, when the source reports one
   *  (llm-bawt: a per-provider edge counter that never repeats). It is part of
   *  the bell incident id, so a new episode is a new notice however fast. */
  episode?: string;
  /** TASK-2327: stopped on purpose (e.g. idle sleep) and wakes on next use. */
  asleep?: boolean;
  /** Optional for compatibility with health sources predating structured waits. */
  items?: HealthDeliveryItem[];
  /** Total waiting deliveries; the producer returns at most 50 named items. */
  item_count?: number;
}

/** One container behind a service check (TASK-1330), as the ops inventory saw it. */
export interface HealthContainer {
  name: string;
  state: string;
  health: string | null;
  /** ISO start time of the current run; null when Docker doesn't report one. */
  startedAt: string | null;
  /** Docker restart-policy restarts since the last operator start; null when unknown. */
  restartCount: number | null;
}

export interface HealthCheckResult {
  id: string | null;
  slug: string;
  name: string;
  group: string;
  kind: HealthCheckKind | "builtin";
  critical: boolean;
  status: HealthStatus;
  reason: string | null;
  latencyMs: number | null;
  /** ISO time this check entered its current status (process-local). */
  since: string | null;
  /** TASK-2327: the status was already in place when monitoring started, so
   *  `since` is only a lower bound on its age. */
  sinceAtLeast?: boolean;
  /** TASK-2327: OK because the service is asleep on purpose, not running. */
  asleep?: boolean;
  /** TASK-2679: not ok, but only an advance warning (e.g. a credential that
   *  still works and expires soon). Visible as degraded; outage alarms skip it. */
  advisory?: boolean;
  /** Muted or in its weekly maintenance hours now: shown on the System page, never as an alert. */
  muted?: boolean;
  /** TASK-1712: the open monitor episode (only while some server records monitor state). */
  episode?: string;
  /** TASK-3921: with `episode`, when this server first saw the current unbroken
   *  run of failures. `since` is then the later moment it was recorded. */
  failingSince?: string;
  children?: HealthCheckChild[];
  /** Service and legacy-container checks: the containers observed. */
  containers?: HealthContainer[];
  /** Provider checks: the provider's own health report. */
  provider?: ProviderCheckDetail;
  /** TASK-3140: slug of the service check this HTTP check tests from inside
   *  (same container), so the System page shows it as one of that service's parts. */
  partOf?: string | null;
  /** TASK-3140: ISO time the watched thing last did its job, when the probe
   *  reports one (heartbeat ping, freshness timestamp, newest recorded change). */
  lastActivityAt?: string | null;
}

export interface SystemHealthPayload {
  status: HealthStatus;
  checkedAt: string;
  summary: Record<HealthStatus, number>;
  checks: HealthCheckResult[];
}

export const HEALTH_TIMEOUT_DEFAULT_MS = 5000;
const HEALTH_TIMEOUT_MIN_MS = 500;
const HEALTH_TIMEOUT_MAX_MS = 30_000;
const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const WAKE_USER_RE = /^[A-Za-z0-9_.@:-]{1,128}$/;
const CONTAINER_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
/** The ops service-identity grammar (llm-bawt `ops/service_identity.py`): `<project>.<service>`. */
export const SERVICE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,62}\.[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;

export type HealthCheckInput = Omit<HealthCheckDefinition, "id">;

/**
 * Validate a create (`partial=false`) or patch (`partial=true`) body. Returns
 * the normalized fields or an error string. Single validator for both routes.
 */
export function validateHealthCheckInput(
  raw: unknown,
  partial: boolean,
): { ok: true; value: Partial<HealthCheckInput> } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "body must be an object" };
  const body = raw as Record<string, unknown>;
  const out: Partial<HealthCheckInput> = {};
  const need = (key: string) => !partial || key in body;

  if (need("slug")) {
    if (typeof body.slug !== "string" || !SLUG_RE.test(body.slug)) return { ok: false, error: "slug must match [a-z0-9][a-z0-9._-]{0,63}" };
    out.slug = body.slug;
  }
  if (need("name")) {
    if (typeof body.name !== "string" || !body.name.trim()) return { ok: false, error: "name is required" };
    out.name = body.name.trim().slice(0, 120);
  }
  if ("group" in body) {
    if (typeof body.group !== "string" || !body.group.trim()) return { ok: false, error: "group must be a non-empty string" };
    out.group = body.group.trim().slice(0, 60);
  }
  if (need("kind")) {
    if (!HEALTH_CHECK_KINDS.includes(body.kind as HealthCheckKind)) return { ok: false, error: "kind must be service, http, docker, provider, heartbeat or alert" };
    out.kind = body.kind as HealthCheckKind;
  }
  if (need("target")) {
    if (typeof body.target !== "string" || !body.target.trim()) return { ok: false, error: "target is required" };
    out.target = body.target.trim();
  }
  if ("config" in body) {
    const config = body.config;
    if (!config || typeof config !== "object" || Array.isArray(config)) return { ok: false, error: "config must be an object" };
    const c = config as Record<string, unknown>;
    const next: HealthCheckConfig = {};
    if (c.expectStatus !== undefined && c.expectStatus !== null) {
      if (!Number.isInteger(c.expectStatus) || (c.expectStatus as number) < 100 || (c.expectStatus as number) > 599) return { ok: false, error: "config.expectStatus must be an HTTP status" };
      next.expectStatus = c.expectStatus as number;
    }
    if (c.timeoutMs !== undefined && c.timeoutMs !== null) {
      if (!Number.isInteger(c.timeoutMs) || (c.timeoutMs as number) < HEALTH_TIMEOUT_MIN_MS || (c.timeoutMs as number) > HEALTH_TIMEOUT_MAX_MS) return { ok: false, error: `config.timeoutMs must be ${HEALTH_TIMEOUT_MIN_MS}-${HEALTH_TIMEOUT_MAX_MS}` };
      next.timeoutMs = c.timeoutMs as number;
    }
    if (c.requiresService !== undefined && c.requiresService !== null) {
      if (typeof c.requiresService !== "string" || !SERVICE_ID_RE.test(c.requiresService)) return { ok: false, error: "config.requiresService must be <project>.<service>" };
      next.requiresService = c.requiresService;
    }
    if (c.sleepReportedBy !== undefined && c.sleepReportedBy !== null) {
      const r = c.sleepReportedBy as Record<string, unknown>;
      if (typeof r !== "object" || Array.isArray(r) || typeof r.check !== "string" || !SLUG_RE.test(r.check)
        || typeof r.child !== "string" || !r.child.trim() || r.child.length > 64) {
        return { ok: false, error: "config.sleepReportedBy must be {check: <slug>, child: <name>}" };
      }
      next.sleepReportedBy = { check: r.check, child: r.child.trim() };
    }
    if (c.assert !== undefined && c.assert !== null) {
      const a = c.assert as Record<string, unknown>;
      if (typeof a !== "object" || Array.isArray(a) || typeof a.path !== "string" || !JSON_PATH_RE.test(a.path)
        || !["string", "number", "boolean"].includes(typeof a.equals)) {
        return { ok: false, error: "config.assert must be {path: <a.b.c>, equals: <string|number|boolean>}" };
      }
      next.assert = { path: a.path, equals: a.equals as string | number | boolean };
    }
    if (c.freshness !== undefined && c.freshness !== null) {
      const f = c.freshness as Record<string, unknown>;
      if (typeof f !== "object" || Array.isArray(f) || typeof f.path !== "string" || !JSON_PATH_RE.test(f.path)
        || !Number.isInteger(f.maxAgeSeconds) || (f.maxAgeSeconds as number) < 1
        || (f.value !== undefined && f.value !== "timestamp" && f.value !== "age")) {
        return { ok: false, error: "config.freshness must be {path: <a.b.c>, maxAgeSeconds: <int ≥ 1>, value?: timestamp|age}" };
      }
      next.freshness = { path: f.path, maxAgeSeconds: f.maxAgeSeconds as number, ...(f.value ? { value: f.value as "timestamp" | "age" } : {}) };
    }
    if (c.heartbeat !== undefined && c.heartbeat !== null) {
      const h = c.heartbeat as Record<string, unknown>;
      const period = h?.periodSeconds;
      const grace = h?.graceSeconds;
      if (typeof h !== "object" || Array.isArray(h) || !Number.isInteger(period)
        || (period as number) < HEARTBEAT_PERIOD_MIN_S || (period as number) > HEARTBEAT_PERIOD_MAX_S
        || (grace !== undefined && grace !== null && (!Number.isInteger(grace) || (grace as number) < 0 || (grace as number) > HEARTBEAT_PERIOD_MAX_S))) {
        return { ok: false, error: `config.heartbeat must be {periodSeconds: ${HEARTBEAT_PERIOD_MIN_S}-${HEARTBEAT_PERIOD_MAX_S}, graceSeconds?: ≥ 0}` };
      }
      next.heartbeat = { periodSeconds: period as number, ...(grace !== undefined && grace !== null ? { graceSeconds: grace as number } : {}) };
    }
    if (c.wake !== undefined && c.wake !== null) {
      const w = c.wake as Record<string, unknown>;
      const bot = typeof w?.bot === "string" && SLUG_RE.test(w.bot) ? w.bot : undefined;
      const capability = typeof w?.capability === "string" && SLUG_RE.test(w.capability) ? w.capability : undefined;
      if (typeof w !== "object" || Array.isArray(w) || (bot === undefined) === (capability === undefined)
        || (w.bot != null && bot === undefined) || (w.capability != null && capability === undefined)
        || typeof w.user !== "string" || !WAKE_USER_RE.test(w.user)
        || (w.runbook !== undefined && w.runbook !== null && (typeof w.runbook !== "string" || w.runbook.length > 2000))) {
        return { ok: false, error: "config.wake must be {bot: <bot id> | capability: <capability>, user: <user id>, runbook?: <text ≤ 2000>}" };
      }
      next.wake = { ...(bot ? { bot } : { capability }), user: w.user, ...(typeof w.runbook === "string" && w.runbook.trim() ? { runbook: w.runbook.trim() } : {}) };
    }
    if (c.alert !== undefined && c.alert !== null) {
      const a = c.alert as Record<string, unknown>;
      const fps = a?.fingerprints;
      if (typeof a !== "object" || Array.isArray(a) || typeof a.user !== "string" || !WAKE_USER_RE.test(a.user)
        || (fps !== undefined && fps !== null && (!Array.isArray(fps) || fps.length > 20
          || !fps.every((f) => typeof f === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(f))))) {
        return { ok: false, error: "config.alert must be {user: <user id>, fingerprints?: [<fingerprint>, …]}" };
      }
      next.alert = { user: a.user, ...(Array.isArray(fps) && fps.length ? { fingerprints: fps as string[] } : {}) };
    }
    if (c.bearerSecret !== undefined && c.bearerSecret !== null) {
      if (typeof c.bearerSecret !== "string" || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(c.bearerSecret)) {
        return { ok: false, error: "config.bearerSecret must be a secret name (lowercase letters, digits, _ or -)" };
      }
      next.bearerSecret = c.bearerSecret;
    }
    if (c.haHistory !== undefined && c.haHistory !== null) {
      const h = c.haHistory as Record<string, unknown>;
      const win = h?.windowSeconds;
      if (typeof h !== "object" || Array.isArray(h) || typeof h.entity !== "string" || !/^[a-z_]+\.[a-z0-9_]+$/.test(h.entity)
        || !Number.isInteger(h.maxAgeSeconds) || (h.maxAgeSeconds as number) < 1
        || (win !== undefined && win !== null && (!Number.isInteger(win) || (win as number) < 60 || (win as number) > 86_400))) {
        return { ok: false, error: "config.haHistory must be {entity: <domain.object_id>, maxAgeSeconds: <int ≥ 1>, windowSeconds?: 60-86400}" };
      }
      next.haHistory = { entity: h.entity, maxAgeSeconds: h.maxAgeSeconds as number, ...(win ? { windowSeconds: win as number } : {}) };
    }
    if (c.mutedUntil !== undefined && c.mutedUntil !== null) {
      if (typeof c.mutedUntil !== "string" || !Number.isFinite(Date.parse(c.mutedUntil))) {
        return { ok: false, error: "config.mutedUntil must be an ISO timestamp" };
      }
      next.mutedUntil = new Date(c.mutedUntil).toISOString();
    }
    if (c.maintenance !== undefined && c.maintenance !== null) {
      const m = c.maintenance as Record<string, unknown>;
      const days = Array.isArray(m?.days) ? m.days : null;
      let zoneOk = m?.timeZone === undefined || m?.timeZone === null;
      if (!zoneOk && typeof m.timeZone === "string") {
        try { new Intl.DateTimeFormat("en-US", { timeZone: m.timeZone }); zoneOk = true; } catch { zoneOk = false; }
      }
      if (typeof m !== "object" || Array.isArray(m) || !days || days.length === 0
        || !days.every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6)
        || typeof m.start !== "string" || !HHMM_RE.test(m.start) || typeof m.end !== "string" || !HHMM_RE.test(m.end)
        || m.start === m.end || !zoneOk) {
        return { ok: false, error: "config.maintenance must be {days: [0-6, ...], start: \"HH:MM\", end: \"HH:MM\", timeZone?: <IANA zone>}" };
      }
      next.maintenance = { days: [...new Set(days as number[])].sort(), start: m.start, end: m.end,
        ...(typeof m.timeZone === "string" ? { timeZone: m.timeZone } : {}) };
    }
    if (c.intervalSeconds !== undefined && c.intervalSeconds !== null) {
      const v = c.intervalSeconds;
      if (!Number.isInteger(v) || (v as number) < MONITOR_INTERVAL_MIN_S || (v as number) > MONITOR_INTERVAL_MAX_S) {
        return { ok: false, error: `config.intervalSeconds must be ${MONITOR_INTERVAL_MIN_S}-${MONITOR_INTERVAL_MAX_S}` };
      }
      next.intervalSeconds = v as number;
    }
    for (const key of ["failAfter", "recoverAfter"] as const) {
      const v = c[key];
      if (v === undefined || v === null) continue;
      if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 20) return { ok: false, error: `config.${key} must be 1-20` };
      next[key] = v as number;
    }
    out.config = next;
  }
  for (const key of ["enabled", "critical"] as const) {
    if (key in body) {
      if (typeof body[key] !== "boolean") return { ok: false, error: `${key} must be boolean` };
      out[key] = body[key] as boolean;
    }
  }
  if ("position" in body) {
    if (!Number.isInteger(body.position)) return { ok: false, error: "position must be an integer" };
    out.position = body.position as number;
  }
  return { ok: true, value: out };
}

/** Kind-specific target rule; needs the merged kind+target (patch may change one). */
export function validateTarget(kind: HealthCheckKind, target: string): string | null {
  if (kind === "service") return SERVICE_ID_RE.test(target) ? null : "service target must be <project>.<service>";
  if (kind === "docker") return CONTAINER_RE.test(target) ? null : "docker target must be a container name";
  if (kind === "provider") return PROVIDER_ID_RE.test(target) ? null : "provider target must be a provider id, e.g. ollama";
  // A heartbeat is pushed to us; its target only says what sends it.
  if (kind === "heartbeat") return target.trim() && target.length <= 200 ? null : "heartbeat target must describe the sender (1-200 characters)";
  // An alert follows a Grafana alertname delivered to the bell.
  if (kind === "alert") return target.trim() && target.length <= 120 ? null : "alert target must be a Grafana alertname (1-120 characters)";
  return /^(https?:\/\/|\{llm\})/.test(target) ? null : "http target must start with http(s):// or {llm}";
}
