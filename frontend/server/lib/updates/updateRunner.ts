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
 */
import { promises as fs, watch, type FSWatcher } from "node:fs";
import path from "node:path";

const VERSION = /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/;
const STATES = new Set(["running", "updated", "rolled_back", "failed", "refused"]);
const MAX_STATUS_BYTES = 128 * 1024;

export type RunnerState = "running" | "updated" | "rolled_back" | "failed" | "refused";

export type RunnerStatus = {
  state: RunnerState;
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
  /** An update was requested and the runner hasn't taken it yet. */
  pending: boolean;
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

async function hasPendingRequest(dir: string): Promise<boolean> {
  const names = await fs.readdir(path.join(dir, "spool", "requests")).catch(() => [] as string[]);
  return names.some((n) => !n.startsWith("."));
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
  return { available: true, pending: await hasPendingRequest(dir), last };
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
  const view = await readUpdateRunner(dir);
  if (!dir || !view.available) throw new UpgradeRefused("This install can't update itself; run the update command on its computer.", 503);
  if (view.pending || (view.last?.state === "running" && !staleRun(view.last))) {
    throw new UpgradeRefused("An update is already in progress.", 409);
  }
  const name = `${Date.now()}-${process.pid}`;
  const tmp = path.join(dir, "spool", "incoming", name);
  // Written beside the watched folder, then renamed into it: the runner never
  // sees a half-written request, and a crash mid-write leaves nothing that
  // starts it (it clears old leftovers in incoming/).
  await fs.writeFile(tmp, `${version}\n`, { mode: 0o644 });
  await fs.rename(tmp, path.join(dir, "spool", "requests", name));
  return { ...view, pending: true };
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
