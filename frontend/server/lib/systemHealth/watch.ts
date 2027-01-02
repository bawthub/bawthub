/** When checks run: the timer, ops and llm-bawt change feeds, the cached verdict, and telling open windows. */
import { OpsHealthClient, type OpsServiceDetails } from "../opsHealth";
import { llmFetch } from "../llmFetch";
import { publishHealthChanged, publishServicesChanged } from "../taskWrites/publish";
import { refreshOutsideAi } from "../outsideAi";
import { opsServicesView } from "../opsServiceProjects";
import type { SystemHealthPayload } from "@/lib/systemHealth";
import { syncProviderChecks } from "./checks";
import { healthForNonAdmin } from "./nonAdmin";
import { runSystemHealth } from "./run";

/**
 * TASK-2104: checks run on the server's own timer, not per request. Every
 * SYSTEM_HEALTH_INTERVAL_MS the timer runs them once (single-flight), and
 * GET /api/system/health serves that cached verdict, so probe cost doesn't
 * depend on how many tabs or devices are polling. A request runs the checks
 * only when there is no usable result (cold start, after a check edit, or a
 * stalled timer) or for an explicit `fresh` refresh, and even then concurrent
 * callers join one run. A check edit invalidates the cache.
 */
/** Reconciliation only (TASK-2105): ops changes arrive via watchOpsHealthChanges;
 * this timer covers DB/HTTP/provider checks and staleness. */
export const SYSTEM_HEALTH_INTERVAL_MS = 60_000;
/** Reuse window; longer than the interval so a GET between ticks never runs probes. */
export const SYSTEM_HEALTH_CACHE_MS = 90_000;
type HealthCacheState = {
  cached: { at: number; payload: SystemHealthPayload } | null;
  inflight: { generation: number; promise: Promise<SystemHealthPayload>; repeat?: Promise<{ payload: SystemHealthPayload; cached: boolean }> } | null;
  generation: number;
};
const healthCache: HealthCacheState = { cached: null, inflight: null, generation: 0 };

export function invalidateSystemHealthCache(): void {
  healthCache.generation += 1;
  healthCache.cached = null;
}

/** What a client shows: status plus each check's status, and the reason of a
 * check that isn't ok. An ok check's reason is live detail ("6 waiting as
 * expected: … 7m") that moves on every run under load, so it is not a change;
 * nor are latency, `since` or checkedAt. A provider's state is: offline and
 * unconfigured servers report status ok. Nor is a ticking age in a failing
 * check's reason ("no ping for 38 hours"): it moved on every run, so one silent
 * heartbeat re-sent the whole verdict each time (TASK-3921). A mute starting or
 * ending is a change: the bell drops or raises the check. */
export function verdictSignature(payload: SystemHealthPayload): string {
  const reason = (status: string, text: unknown) => {
    if (status === "ok") return null;
    return typeof text === "string" ? text.replace(/\b(?:just over )?\d+(?:\.\d+)?\s?(?:s|min|m|h|d|(?:second|minute|hour|day)s?)\b/g, "#") : text ?? null;
  };
  return JSON.stringify([payload.status, payload.checks.map((c) => [c.slug, c.status, reason(c.status, c.reason), c.provider?.state ?? null, !!c.muted,
    c.children?.map((k) => [k.name, k.status, reason(k.status, k.reason)])])]);
}

let lastVerdict: string | null = null;
const publishBothViews = async (payload: SystemHealthPayload) => publishHealthChanged(payload, await healthForNonAdmin(payload));
let publishVerdict: (payload: SystemHealthPayload) => Promise<void> = publishBothViews;
let publishServices: (services: object) => Promise<void> = publishServicesChanged;
/** Test seams. */
export function setVerdictPublisher(fn: typeof publishVerdict | null, services: typeof publishServices | null = null): void {
  publishVerdict = fn ?? publishBothViews;
  publishServices = services ?? publishServicesChanged;
  lastVerdict = null;
  lastInventory = null;
}

/** TASK-2105 S4: tell open UIs when the verdict changes. TASK-3210: the
 * event carries the verdict itself, so they write it instead of refetching. */
function noteVerdict(payload: SystemHealthPayload): void {
  const signature = verdictSignature(payload);
  if (signature === lastVerdict) return;
  lastVerdict = signature;
  void publishVerdict(payload);
}

export async function getSystemHealth(
  { fresh = false, probe, run = runSystemHealth, now = Date.now }:
  { fresh?: boolean; probe?: string; run?: (opts?: { probe?: string }) => Promise<SystemHealthPayload>; now?: () => number } = {},
): Promise<{ payload: SystemHealthPayload; cached: boolean }> {
  const hit = healthCache.cached;
  if (!fresh && !probe && hit && now() - hit.at < SYSTEM_HEALTH_CACHE_MS) return { payload: hit.payload, cached: true };
  // A forced probe can't join a run that may have reused that check's result,
  // and can't overlap one either: the older run would finish later and put its
  // stale result back. It waits for the current run, then runs on its own.
  if (probe) while (healthCache.inflight) await healthCache.inflight.promise.catch(() => undefined);
  const generation = healthCache.generation;
  const pending = healthCache.inflight;
  if (!probe && pending && pending.generation === generation) {
    if (!fresh) return { payload: await pending.promise, cached: true };
    // The run may have read a check before the change that asked for this one:
    // repeat it once, shared by everyone who asks while it is still going.
    pending.repeat ??= pending.promise.catch(() => undefined).then(() => getSystemHealth({ fresh: true, run, now }));
    return pending.repeat;
  }
  const promise = probe ? run({ probe }) : run();
  healthCache.inflight = { generation, promise };
  try {
    const payload = await promise;
    if (healthCache.generation === generation) healthCache.cached = { at: now(), payload };
    noteVerdict(payload);
    return { payload, cached: false };
  } finally {
    if (healthCache.inflight?.promise === promise) healthCache.inflight = null;
  }
}

/**
 * An ops change-version move (container inventory, gates, ops jobs) reruns
 * the checks; open UIs hear about it only when the verdict moves (noteVerdict).
 * TASK-3177: publishing on every move made every window refetch health, TTS
 * and avatar status ~24 times a minute while idle. TASK-3210: when the
 * Services inventory moves, its rows go out on `services_changed`, so the
 * Services view updates without a refetch. app:resync repairs the rest.
 */
export async function refreshOnOpsChange(
  { run = () => getSystemHealth({ fresh: true }), inventory = () => new OpsHealthClient().servicesDetailed() }:
  { run?: () => Promise<{ payload: SystemHealthPayload }>; inventory?: () => Promise<OpsServiceDetails> } = {},
): Promise<void> {
  await run();
  // The Services view also shows instance counts and actions, which leave the
  // verdict alone (TASK-1184): send that inventory when it moves.
  // An unreadable inventory goes out too (the view clears its rows and
  // controls, as its failed GET did), once per outage; the first good read
  // after it always differs, so recovery to identical rows is sent as well.
  let view: object;
  let signature: string;
  try {
    const details = await inventory();
    view = opsServicesView(details);
    signature = inventorySignature(details);
  } catch (error) {
    view = { error: error instanceof Error ? error.message : "ops services unavailable" };
    signature = UNAVAILABLE_INVENTORY;
  }
  // No baseline yet (first change after boot) counts as moved: one extra
  // event beats swallowing a real first change the watcher never sampled.
  if (signature === lastInventory) return;
  lastInventory = signature;
  await publishServices(view);
}

let lastInventory: string | null = null;
const UNAVAILABLE_INVENTORY = "\u0000unavailable";
/** Everything the Services view renders: service ids, each instance's id,
 * name, state and health, and each action; observedAt times are not a change. */
export function inventorySignature(details: OpsServiceDetails): string {
  return JSON.stringify(details.services.map((s) => [s.id,
    s.instances.map((i) => [i.instanceId, i.name, i.state, i.health]),
    s.capabilities?.map((c) => [c.operation, c.action, c.args]) ?? null]));
}

const PROVIDER_SYNC_RETRY_MAX_MS = 5 * 60_000;
const PROVIDER_SYNC_RETRY_BASE_MS = 15_000;
/** Retry delay after consecutive provider row sync failures (15s, 30s, 60s…
 * up to 5 min); null after a success, since a provider connect now publishes
 * an llm-bawt health change that reruns the sync (TASK-2105 S3). */
export function nextProviderSyncDelayMs(consecutiveFailures: number): number | null {
  if (consecutiveFailures <= 0) return null;
  return Math.min(PROVIDER_SYNC_RETRY_BASE_MS * 2 ** (consecutiveFailures - 1), PROVIDER_SYNC_RETRY_MAX_MS);
}

/** llm-bawt's app health change version (TASK-2105 S3): provider credential
 * writes, connects, expiries, Ollama reachability flips and maintenance job
 * flips move it. Same long-poll contract as the ops change feed. */
export const llmHealthChanges: Pick<OpsHealthClient, "waitForChange"> = {
  async waitForChange(seen: number, signal?: AbortSignal): Promise<number> {
    const response = await llmFetch(null, `/v1/health/changes/${Math.max(0, Math.trunc(seen))}`, { signal, timeoutMs: 35_000 });
    if (response.status !== 200) throw new Error(`llm-bawt health changes returned HTTP ${response.status}`);
    const body = (await response.json()) as { schemaVersion?: unknown; version?: unknown };
    if (body.schemaVersion !== 1 || typeof body.version !== "number" || !Number.isSafeInteger(body.version) || body.version < 0) {
      throw new Error("malformed llm-bawt health change");
    }
    return body.version;
  },
};
const OPS_WATCH_BACKOFF_BASE_MS = 1_000;
const OPS_WATCH_BACKOFF_MAX_MS = 30_000;
export function nextOpsWatchBackoffMs(consecutiveFailures: number): number {
  return Math.min(OPS_WATCH_BACKOFF_BASE_MS * 2 ** Math.max(0, consecutiveFailures - 1), OPS_WATCH_BACKOFF_MAX_MS);
}

/** Long-poll a health change version (ops by default; llm-bawt via
 * `llmHealthChanges`) and rerun checks when it changes (TASK-2105). Errors back off 1s→30s; the first answer only records the
 * baseline. Returns a stop function. */
export function watchOpsHealthChanges(
  { ops = new OpsHealthClient(), refresh = () => getSystemHealth({ fresh: true }), sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      t.unref?.();
      signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
    }), label = "ops" }:
  { ops?: Pick<OpsHealthClient, "waitForChange">; refresh?: () => Promise<unknown>; sleep?: (ms: number, signal: AbortSignal) => Promise<void>; label?: string } = {},
): { stop: () => void; done: Promise<void> } {
  const controller = new AbortController();
  const done = (async () => {
    let seen = 0;
    let failures = 0;
    while (!controller.signal.aborted) {
      try {
        const version = await ops.waitForChange(seen, controller.signal);
        const recovered = failures > 0;
        failures = 0;
        // After an outage the first answer is a fresh baseline that may hide a
        // change, so catch up once ops is reachable again.
        if (recovered || (seen !== 0 && version !== seen)) {
          await refresh().catch((error: unknown) => {
            console.warn("[systemHealth] change-driven run failed:", error instanceof Error ? error.message : error);
          });
        }
        seen = version;
      } catch (error) {
        if (controller.signal.aborted) break;
        failures += 1;
        // Lost the stream: the next answer may hide a change, so resync once it returns.
        seen = 0;
        if (failures === 1) console.warn(`[systemHealth] ${label} change watch failed:`, error instanceof Error ? error.message : error);
        await sleep(nextOpsWatchBackoffMs(failures), controller.signal);
      }
    }
  })();
  return { stop: () => controller.abort(), done };
}

let healthTimer: ReturnType<typeof setInterval> | null = null;
let stopOpsWatch: (() => void) | null = null;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
/** Start the server-side check loop (once per process); returns a stop function. */
export function startSystemHealthTimer(intervalMs = SYSTEM_HEALTH_INTERVAL_MS): () => void {
  if (!healthTimer) {
    let syncFailures = 0;
    // Provider row sync: at start and on every llm-bawt health change (a
    // connect publishes one). Timer only to retry a failure: 15s doubling.
    const sync = (): Promise<void> => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = null;
      return syncProviderChecks().then(() => {
        syncFailures = 0;
      }).catch((error: unknown) => {
        syncFailures += 1;
        console.warn("[systemHealth] provider check sync skipped:", error instanceof Error ? error.message : error);
      }).finally(() => {
        const delay = nextProviderSyncDelayMs(syncFailures);
        if (!healthTimer || delay === null) return;
        syncTimer = setTimeout(() => { void sync().then(() => getSystemHealth({ fresh: true })).catch(() => {}); }, delay);
        syncTimer.unref?.();
      });
    };
    // Timer: 60s reconciliation. Covers what has no event to push: llm-bawt's
    // time-based internal checks (queue/admission staleness), the voice
    // pipeline and dev-API HTTP probes, this DB, and any missed change.
    const tick = () => {
      void getSystemHealth({ fresh: true }).catch((error: unknown) => {
        console.warn("[systemHealth] scheduled run failed:", error instanceof Error ? error.message : error);
      });
    };
    healthTimer = setInterval(tick, intervalMs);
    healthTimer.unref?.();
    void sync().then(tick);
    const opsWatch = watchOpsHealthChanges({ refresh: refreshOnOpsChange }).stop;
    const llmWatch = watchOpsHealthChanges({
      ops: llmHealthChanges, label: "llm-bawt",
      // Connecting or removing a provider also changes which companies' AI is used (TASK-4766).
      refresh: () => Promise.all([refreshOutsideAi().catch((error: unknown) => {
        console.warn("[outsideAi] reread failed:", error instanceof Error ? error.message : error);
      }), sync().then(() => getSystemHealth({ fresh: true }))]),
    }).stop;
    stopOpsWatch = () => { opsWatch(); llmWatch(); };
  }
  return () => {
    if (healthTimer) clearInterval(healthTimer);
    healthTimer = null;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = null;
    stopOpsWatch?.();
    stopOpsWatch = null;
  };
}
