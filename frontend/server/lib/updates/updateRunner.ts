/**
 * Owner-initiated updates (TASK-2924).
 *
 * The installer runs a small update runner on the host computer
 * (deploy/update-runner.sh, started by launchd or a systemd user unit) and
 * mounts two of its folders here: spool/ (writable) and public/ (read-only).
 * Starting an update writes one file naming the release version in
 * spool/incoming/ and renames it into spool/requests/; the runner checks that
 * release (signed, newer than the installed one), runs its installer with
 * `update` and writes public/status.json. That file outlives the restarts the
 * update causes, so Settings › Updates shows the result after reconnecting.
 * Nothing here runs a command, and nothing the runner executes is mounted.
 *
 * TASK-3040: the same runner renames a managed address. A `rename LABEL`
 * request runs the installed installer's `configure --name LABEL`; its status
 * carries action "rename" and the new address.
 */
import { promises as fs, watch, type FSWatcher } from "node:fs";
import path from "node:path";

const VERSION = /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/;
const STATES = new Set(["running", "updated", "renamed", "rolled_back", "failed", "refused"]);
const MAX_STATUS_BYTES = 128 * 1024;
const ADDRESS = /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/;
/** A friendly name: 3-30 of a-z, 0-9 and single hyphens, starting with a letter. */
export const LABEL = /^[a-z][a-z0-9-]{1,28}[a-z0-9]$/;
export function labelValid(label: string): boolean {
  return LABEL.test(label) && !label.includes("--") && !label.startsWith("i-") && !label.startsWith("xn-");
}

export type RunnerState = "running" | "updated" | "renamed" | "rolled_back" | "failed" | "refused";
export type RunnerAction = "update" | "rename";

export type RunnerStatus = {
  state: RunnerState;
  /** What the run did: an update, or a change of this computer's address. */
  action: RunnerAction;
  /** After a rename, the new address (https://name[:port]). */
  name: string | null;
  version: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  message: string | null;
  /** Path of the update log on the host computer. */
  log: string | null;
};

export type UpdateRunnerView = {
  /** The host runner is installed, so this install can update itself. */
  available: boolean;
  /** An update or rename was requested and the runner hasn't taken it yet. */
  pending: boolean;
  /** Which one, while pending (TASK-3040). */
  pendingAction?: RunnerAction;
  last: RunnerStatus | null;
};

export function runnerDir(): string | null {
  const dir = process.env.BAWTHUB_UPDATE_RUNNER_DIR?.trim();
  return dir ? dir : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 && v.length <= 2000 ? v : null;
}

export function parseRunnerStatus(text: string): RunnerStatus | null {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return null; }
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.schema !== "bawthub.update-runner/v1" || typeof d.state !== "string" || !STATES.has(d.state)) return null;
  const version = str(d.version);
  return {
    state: d.state as RunnerState,
    action: d.action === "rename" ? "rename" : "update",
    name: (() => { const n = str(d.name); return n && ADDRESS.test(n) ? n : null; })(),
    version: version && VERSION.test(version) ? version : null,
    startedAt: str(d.started_at),
    finishedAt: str(d.finished_at),
    message: str(d.message),
    log: str(d.log),
  };
}

async function exists(p: string): Promise<boolean> {
  return fs.stat(p).then(() => true, () => false);
}

/** The action of the oldest request the runner hasn't taken yet, or null. */
async function pendingRequest(dir: string): Promise<RunnerAction | null> {
  const names = (await fs.readdir(path.join(dir, "spool", "requests")).catch(() => [] as string[]))
    .filter((n) => !n.startsWith(".")).sort();
  if (!names.length) return null;
  const head = await fs.readFile(path.join(dir, "spool", "requests", names[0]), "utf8").catch(() => "");
  return head.startsWith("rename ") ? "rename" : "update";
}

export async function readUpdateRunner(dir: string | null = runnerDir()): Promise<UpdateRunnerView> {
  if (!dir || !(await exists(path.join(dir, "public", "runner.json")))) return { available: false, pending: false, last: null };
  let last: RunnerStatus | null = null;
  try {
    const handle = await fs.open(path.join(dir, "public", "status.json"), "r");
    try {
      const buf = Buffer.alloc(MAX_STATUS_BYTES);
      const { bytesRead } = await handle.read(buf, 0, MAX_STATUS_BYTES, 0);
      last = parseRunnerStatus(buf.subarray(0, bytesRead).toString("utf8"));
    } finally {
      await handle.close();
    }
  } catch {
    last = null;
  }
  const pendingAction = await pendingRequest(dir);
  return pendingAction ? { available: true, pending: true, pendingAction, last } : { available: true, pending: false, last };
}

/** A run that never finished (the computer lost power mid-update) stops blocking after this long. */
const STALE_RUN_MS = 3 * 60 * 60 * 1000;

export function staleRun(status: RunnerStatus, now = Date.now()): boolean {
  const started = status.startedAt ? Date.parse(status.startedAt) : NaN;
  return !Number.isFinite(started) || now - started > STALE_RUN_MS;
}

export class UpgradeRefused extends Error {
  constructor(message: string, readonly status: 400 | 409 | 503) { super(message); }
}

/**
 * Ask the host runner to update to `version`. The caller has already checked
 * the owner and that `version` is the newer release on this install's channel.
 */
export async function requestUpgrade(version: string, dir: string | null = runnerDir()): Promise<UpdateRunnerView> {
  if (!VERSION.test(version)) throw new UpgradeRefused("Not a release version", 400);
  return writeRequest(`${version}\n`, dir, "This install can't update itself; run the update command on its computer.");
}

/**
 * Ask the host runner to give this computer a new managed address (TASK-3040).
 * The runner runs the installed installer's `configure --name LABEL`; the old
 * address keeps redirecting to the new one.
 */
export async function requestRename(label: string, dir: string | null = runnerDir()): Promise<UpdateRunnerView> {
  if (!labelValid(label)) throw new UpgradeRefused("A name is 3 to 30 lowercase letters, digits or single hyphens, starting with a letter.", 400);
  if (!(await readNameService(dir))) throw new UpgradeRefused("This install's address isn't a managed BawtHub name.", 503);
  return writeRequest(`rename ${label}\n`, dir, "This install can't change its address from here; run the installer's configure on its computer.");
}

async function writeRequest(body: string, dir: string | null, unavailable: string): Promise<UpdateRunnerView> {
  const view = await readUpdateRunner(dir);
  if (!dir || !view.available) throw new UpgradeRefused(unavailable, 503);
  if (view.pending || (view.last?.state === "running" && !staleRun(view.last))) {
    const busy = view.pendingAction ?? view.last?.action;
    throw new UpgradeRefused(busy === "rename" ? "An address change is already in progress." : "An update is already in progress.", 409);
  }
  const name = `${Date.now()}-${process.pid}`;
  const tmp = path.join(dir, "spool", "incoming", name);
  // Written beside the watched folder, then renamed into it: the runner never
  // sees a half-written request, and a crash mid-write leaves nothing that
  // starts it (it clears old leftovers in incoming/).
  await fs.writeFile(tmp, body, { mode: 0o644 });
  await fs.rename(tmp, path.join(dir, "spool", "requests", name));
  return { ...view, pending: true, pendingAction: body.startsWith("rename ") ? "rename" : "update" };
}

/**
 * The managed-name service this install's address comes from, as the host
 * runner recorded it in runner.json; null when the address isn't managed.
 */
export async function readNameService(dir: string | null = runnerDir()): Promise<string | null> {
  if (!dir) return null;
  try {
    const text = await fs.readFile(path.join(dir, "public", "runner.json"), "utf8");
    const api = (JSON.parse(text) as Record<string, unknown>).lan_name_api;
    return typeof api === "string" && /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(api) ? api : null;
  } catch {
    return null;
  }
}

export type NameAvailability = {
  label: string;
  available: boolean;
  /** The full host name the label would give. */
  name: string | null;
  reason: "invalid" | "reserved" | "blocked" | "taken" | "unavailable" | null;
};

const REASONS = new Set(["invalid", "reserved", "blocked", "taken"]);

/** Ask the name service whether `label` is free. Never throws. */
export async function checkName(
  label: string, api: string, fetcher: typeof fetch = fetch,
): Promise<NameAvailability> {
  if (!labelValid(label)) return { label, available: false, name: null, reason: "invalid" };
  try {
    const res = await fetcher(`${api}/v1/names/${label}`, { signal: AbortSignal.timeout(5000), redirect: "error" });
    if (!res.ok) return { label, available: false, name: null, reason: "unavailable" };
    const d = await res.json() as Record<string, unknown>;
    const name = typeof d.name === "string" && /^[a-z0-9.-]{1,253}$/.test(d.name) ? d.name : null;
    const reason = typeof d.reason === "string" && REASONS.has(d.reason) ? d.reason as NameAvailability["reason"] : null;
    return { label, available: d.available === true, name, reason: d.available === true ? null : reason ?? "unavailable" };
  } catch {
    return { label, available: false, name: null, reason: "unavailable" };
  }
}

/**
 * Announce status changes (the runner writing status.json, taking a request)
 * on the app stream. Event-driven through fs.watch; clients also refetch on
 * resync after the update restarts this server. Returns a stop function.
 */
export function watchUpdateRunner(announce: () => Promise<void>, dir: string | null = runnerDir()): () => void {
  if (!dir) return () => undefined;
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const changed = () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; void announce().catch(() => undefined); }, 500);
    timer.unref?.();
  };
  for (const target of [path.join(dir, "public"), path.join(dir, "spool", "requests")]) {
    try {
      const w = watch(target, { persistent: false }, changed);
      w.on("error", () => undefined);
      watchers.push(w);
    } catch {
      // Not mounted (no runner on this computer): nothing to watch.
    }
  }
  return () => {
    for (const w of watchers) w.close();
    if (timer) clearTimeout(timer);
  };
}
