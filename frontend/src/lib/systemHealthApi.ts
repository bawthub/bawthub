import { systemApiCall } from "./systemApi";
import type { HealthCheckDefinition, HealthCheckInput, SystemHealthPayload } from "./systemHealth";

const call = async <T,>(path: string, init?: RequestInit): Promise<T> => (await systemApiCall(path, init)) as T;

/** Prefix key: invalidating it refreshes both the aggregate and the check definitions. */
export const HEALTH_QUERY_KEY = ["system-health"] as const;
/** Window event the unified stream relays `health_changed` as (TASK-2105 S4). */
export const HEALTH_CHANGED_WINDOW_EVENT = "app:health-changed";
/** Window event the unified stream relays `services_changed` as (TASK-3210). */
export const SERVICES_CHANGED_WINDOW_EVENT = "app:services-changed";

/** The verdict a `health_changed` frame carries (TASK-3210); null for an older
 * status-only frame or a malformed one, which falls back to a refetch. */
/** The later-checked of two verdicts (ties go to `next`), so a delayed frame
 * or read never rolls a fresher verdict back (TASK-3210). */
export function newerHealth(current: SystemHealthPayload | undefined, next: SystemHealthPayload): SystemHealthPayload {
  if (!current) return next;
  return Date.parse(next.checkedAt) >= Date.parse(current.checkedAt) ? next : current;
}

export function healthFromEvent(event: Event): SystemHealthPayload | null {
  const health = (event as CustomEvent<{ health?: unknown } | null>).detail?.health;
  if (health === undefined) return null;
  try { return parseSystemHealth(health); } catch { return null; }
}
export const HEALTH_CHECKS_QUERY_KEY = ["system-health", "checks"] as const;

export function parseSystemHealth(value: unknown): SystemHealthPayload {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const status = (v: unknown) => v === "ok" || v === "degraded" || v === "down";
  const nullableText = (v: unknown) => v === null || typeof v === "string";
  const child = (v: unknown) => record(v) && typeof v.name === "string" && status(v.status) && nullableText(v.reason);
  const summary = record(value) ? value.summary : null;
  if (!record(value) || !status(value.status) || typeof value.checkedAt !== "string"
    || !Number.isFinite(Date.parse(value.checkedAt)) || !record(summary)
    || !["ok", "degraded", "down"].every((key) => typeof summary[key] === "number" && Number.isFinite(summary[key]) && summary[key] >= 0)
    || !Array.isArray(value.checks) || !value.checks.every((v: unknown) => record(v)
      && ["slug", "name", "group"].every((key) => typeof v[key] === "string")
      && nullableText(v.id) && typeof v.kind === "string" && v.kind.length > 0
      && typeof v.critical === "boolean" && status(v.status) && nullableText(v.reason)
      && nullableText(v.since) && (v.latencyMs === null || typeof v.latencyMs === "number")
      && (v.children === undefined || (Array.isArray(v.children) && v.children.every(child)))
      && (v.provider === undefined || (record(v.provider) && typeof v.provider.id === "string"
        && typeof v.provider.state === "string" && nullableText(v.provider.detail))))) {
    throw new Error("Invalid system health response");
  }
  return value as unknown as SystemHealthPayload;
}

/** The server's cached verdict; `fresh` asks it to run the checks now (explicit refresh only). */
export const fetchSystemHealth = async (fresh = false) => parseSystemHealth(await call<unknown>(
  fresh ? "/api/system/health?fresh=1" : "/api/system/health", { signal: AbortSignal.timeout(35_000) },
));
export const fetchHealthChecks = () =>
  call<{ checks: HealthCheckDefinition[] }>("/api/system/health/checks").then((r) => r.checks);
export const createHealthCheck = (input: Partial<HealthCheckInput>) =>
  call<{ check: HealthCheckDefinition }>("/api/system/health/checks", { method: "POST", body: JSON.stringify(input) });
export const updateHealthCheck = (id: string, patch: Partial<HealthCheckInput>) =>
  call<{ check: HealthCheckDefinition }>(`/api/system/health/checks/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) });
export const deleteHealthCheck = (id: string) =>
  // An introduced default comes back `{deleted:false, disabled:true}` (kept as a disabled row).
  call<{ deleted: boolean; disabled?: boolean }>(`/api/system/health/checks/${encodeURIComponent(id)}`, { method: "DELETE" });
/** Compose service ids the ops inventory currently observes, for the check form's suggestions. */
export const fetchHealthServices = () =>
  call<{ services: string[] }>("/api/system/health/services").then((r) => r.services);
/** A new heartbeat ping token (the old one stops working); shown once. */
export const rotateHeartbeatToken = (id: string) =>
  call<{ token: string; pingPath: string }>(`/api/system/health/checks/${encodeURIComponent(id)}/heartbeat-token`, { method: "POST" });
export const restoreDefaultHealthChecks = () =>
  call<{ restored: number }>("/api/system/health/checks/restore-defaults", { method: "POST" });
