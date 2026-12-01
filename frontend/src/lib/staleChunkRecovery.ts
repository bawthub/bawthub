/**
 * Stale-chunk recovery: bounded, guarded reloads that wait for the server first.
 * ─────────────────────────────────────────────────────────────────────────
 * An open tab holds an old module graph. After a dev-server restart, a
 * dependency re-optimization or a prod release that replaced hashed chunks,
 * the next `import()` rejects ("Failed to fetch dynamically imported module").
 * A hard reload fixes it — but only once the server is answering again. An
 * immediate reload during a dev restart lands while the server is still down,
 * fails the same way inside the loop guard, and leaves the error card up.
 *
 * So: decide synchronously whether a reload is allowed (loop guard), then
 * probe the page (and the failed module, when its URL is known) until the
 * server answers, and reload. A 404 counts as answering: the server is up and
 * the old chunk is simply gone, which the reload fixes. The wait is bounded;
 * after it the reload happens anyway. A different module can fail on the new
 * document even if the first module is healthy again. Allow one backed-off
 * follow-up for that case, not for the same or an unidentified module.
 */

export const RELOAD_KEY = "rootEB:lastChunkReload";
/** Bound chained reloads when failures persist across documents. */
export const RELOAD_GUARD_MS = 30_000;
export const FOLLOWUP_BACKOFF_MS = 1_500;
/** Longest we wait for the server before reloading anyway. */
export const READY_WAIT_MS = 60_000;
const PROBE_DELAYS_MS = [0, 500, 1_000, 2_000, 3_000];
/** A probe whose response hasn't arrived by now is aborted and counts as "not answering". */
export const PROBE_TIMEOUT_MS = 5_000;

/** Message shapes for a failed dynamic import across Chromium/WebKit/Gecko + Vite. */
const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Failed to load module script|ChunkLoadError|Loading chunk [\w-]+ failed/i;

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  return CHUNK_ERROR_RE.test(errorText(error));
}

/** Same-origin URL of the module that failed, when the message names one. */
export function failedModuleUrl(error: unknown, origin: string): string | null {
  if (!error) return null;
  const match = errorText(error).match(/https?:\/\/[^\s'"]+/);
  if (!match) return null;
  try {
    const url = new URL(match[0].replace(/[).,;]+$/, ""));
    return url.origin === origin ? url.href : null;
  } catch {
    return null;
  }
}

export interface RecoveryDeps {
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  now(): number;
  fetch(url: string, signal: AbortSignal): Promise<{ status: number }>;
  sleep(ms: number): Promise<void>;
  reload(): void;
  origin: string;
  pageUrl: string;
}

function browserDeps(): RecoveryDeps {
  let storage: RecoveryDeps["storage"] = null;
  try {
    storage = window.sessionStorage;
  } catch {
    /* storage unavailable */
  }
  return {
    storage,
    now: () => Date.now(),
    fetch: (url, signal) => fetch(url, { cache: "no-store", credentials: "same-origin", signal }),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    reload: () => window.location.reload(),
    origin: window.location.origin,
    pageUrl: window.location.href,
  };
}

interface ReloadMarker {
  at: number;
  modulePath: string | null;
  followup: boolean;
}

function recentReload(deps: RecoveryDeps): ReloadMarker | null {
  try {
    const marker: unknown = JSON.parse(deps.storage?.getItem(RELOAD_KEY) ?? "null");
    // Numeric markers from older builds still suppress a repeat reload.
    const last: Partial<ReloadMarker> | null = typeof marker === "number" ? { at: marker }
      : marker && typeof marker === "object" ? marker as Partial<ReloadMarker> : null;
    if (typeof last?.at !== "number" || deps.now() - last.at >= RELOAD_GUARD_MS) return null;
    return {
      at: last.at,
      modulePath: typeof last.modulePath === "string" ? last.modulePath : null,
      followup: last.followup !== false,
    };
  } catch {
    return null;
  }
}

/**
 * One bounded request: the HTTP status, or null on a network error or when no
 * response arrives within PROBE_TIMEOUT_MS (the request is then aborted). A
 * connected-but-stalled proxy or dev server can't hold recovery open.
 */
async function probe(deps: RecoveryDeps, url: string): Promise<number | null> {
  const controller = new AbortController();
  try {
    return await Promise.race([
      deps.fetch(url, controller.signal).then((response) => response.status),
      deps.sleep(PROBE_TIMEOUT_MS).then(() => null),
    ]);
  } catch {
    return null;
  } finally {
    controller.abort();
  }
}

/** The page answers below 5xx and the module (if known) isn't a gateway/unavailable error. */
async function serverAnswers(deps: RecoveryDeps, moduleUrl: string | null): Promise<boolean> {
  const page = await probe(deps, deps.pageUrl);
  if (page === null || page >= 500) return false;
  if (moduleUrl) {
    const mod = await probe(deps, moduleUrl);
    if (mod === null || mod === 502 || mod === 503) return false;
  }
  return true;
}

/**
 * Every iteration is bounded (one delay ≤ 3s plus at most two probes of
 * PROBE_TIMEOUT_MS each), so the reload happens no later than
 * READY_WAIT_MS + 13s after recovery starts, whatever the network does.
 */
async function waitThenReload(
  deps: RecoveryDeps, moduleUrl: string | null, marker: Omit<ReloadMarker, "at">,
): Promise<void> {
  const deadline = deps.now() + READY_WAIT_MS;
  for (let attempt = 0; ; attempt += 1) {
    const delay = attempt === 0 && marker.followup ? FOLLOWUP_BACKOFF_MS
      : PROBE_DELAYS_MS[Math.min(attempt, PROBE_DELAYS_MS.length - 1)];
    await deps.sleep(delay);
    if (await serverAnswers(deps, moduleUrl)) break;
    if (deps.now() >= deadline) break;
  }
  try {
    deps.storage?.setItem(RELOAD_KEY, JSON.stringify({ ...marker, at: deps.now() }));
  } catch {
    /* Keep the existing best-effort storage behavior for the initial reload. */
  }
  deps.reload();
}

let pending: Promise<void> | null = null;

/**
 * Start recovery for a chunk-load failure. Returns true when a reload is under
 * way (or already pending), false when the loop guard refuses — the caller
 * should then show the error UI.
 */
export function recoverFromStaleChunk(error?: unknown, deps: RecoveryDeps = browserDeps()): boolean {
  if (pending) return true;
  const moduleUrl = failedModuleUrl(error, deps.origin);
  // Compare paths, not volatile query/hash values, and never persist those values.
  const modulePath = moduleUrl ? new URL(moduleUrl).pathname : null;
  const last = recentReload(deps);
  if (last) {
    if (!deps.storage || last.followup || !last.modulePath || !modulePath || modulePath === last.modulePath) return false;
    // Spend the extra attempt before waiting. If we cannot record it, don't
    // start a reload that could repeatedly claim the same extra attempt.
    try {
      deps.storage.setItem(RELOAD_KEY, JSON.stringify({ ...last, followup: true }));
    } catch {
      return false;
    }
  }
  pending = waitThenReload(deps, moduleUrl, { modulePath, followup: last !== null });
  return true;
}

/** Test hook: forget a pending recovery. */
export function resetStaleChunkRecoveryForTests(): void {
  pending = null;
}
