/**
 * TASK-4793: the nightly backup's last result, as deploy/backup.sh wrote it to
 * the update runner's public folder. While the backup is on, it is one built-in
 * row in the health run, so a failed or missed night shows in the bell.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { runnerDir } from "../updates/updateRunner";
import type { Verdict } from "./evaluate";

/** A night plus room for a long backup and a computer that woke late. */
const STALE_MS = 36 * 60 * 60 * 1000;
/** A backup still running after this long was cut off (power loss). */
const STUCK_MS = 12 * 60 * 60 * 1000;

export const BACKUP_CHECK = { id: null, slug: "backup.nightly", name: "Nightly backup", group: "BawtHub", kind: "builtin" as const, critical: false };

export type BackupStatus = {
  state: string | null; message: string | null;
  startedAt: string | null; enabledAt: string | null; lastGoodAt: string | null;
};

/** The recorded result, or null when there is no backup turned on here. */
export async function readBackupStatus(dir: string | null = runnerDir()): Promise<BackupStatus | null> {
  const report = await readNightlyBackup(dir);
  return report?.enabled ? report.status : null;
}

/** Admin view. A missing runner or unreadable report is not evidence that the schedule is off. */
export async function readNightlyBackup(dir: string | null = runnerDir(), now = Date.now()) {
  if (!dir) return null;
  const folder = path.join(dir, "public");
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(await fs.readFile(path.join(folder, "backup.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && await fs.stat(folder).then(s => s.isDirectory(), () => false)) {
      return { enabled: false } as const;
    }
    return null;
  }
  if (data?.schema !== "bawthub.backup/v1" || typeof data.enabled !== "boolean") return null;
  const text = (key: string) => typeof data[key] === "string" ? data[key].slice(0, 500) || null : null;
  const time = (at: string | null) => at ? Date.parse(at) : NaN;
  // `backup on` publishes new paths with the previous run's timestamps.
  // Times have second precision, so a tie cannot prove which location was used.
  const enabledAt = text("enabled_at");
  const startedAt = text("started_at");
  const previousRun = enabledAt && !(time(startedAt) >= time(enabledAt));
  const currentCopy = (at: string | null) => !enabledAt || (!previousRun && time(at) > time(enabledAt)) ? at : null;
  const status = {
    state: previousRun ? null : text("state"), message: previousRun ? null : text("message"),
    startedAt: previousRun ? null : startedAt, enabledAt, lastGoodAt: currentCopy(text("last_good_at")),
  };
  const second = text("second_copy");
  const copiedAt = second ? currentCopy(text("last_second_copy_at")) : null;
  const localDone = time(status.lastGoodAt) >= time(status.startedAt);
  const running = status.state === "running" && now - time(status.startedAt) <= STUCK_MS;
  const kind = !data.enabled ? "off" : running ? "running"
    : status.state === "failed" ? (localDone && second && !(time(copiedAt) >= time(status.startedAt)) ? "partial" : "failed")
    : evaluateBackup(status, now).status === "down" ? "missed"
    : !status.lastGoodAt ? "pending" : !second ? "local"
    : time(copiedAt) >= time(status.lastGoodAt) ? "both" : "local";
  return {
    enabled: data.enabled, kind, status, second, copiedAt, folder: text("folder"), at: text("at"),
    keep: typeof data.keep === "number" ? data.keep : null,
    kib: status.lastGoodAt && typeof data.last_good_kib === "number" ? data.last_good_kib : null,
  };
}

export function evaluateBackup(status: BackupStatus, now = Date.now()): Verdict {
  const age = (at: string | null) => { const t = at ? Date.parse(at) : NaN; return Number.isFinite(t) ? now - t : Infinity; };
  const seen = { lastActivityAt: status.lastGoodAt };
  if (status.state === "failed") return { status: "down", reason: status.message ?? "The last backup failed", ...seen };
  if (status.state === "running" && age(status.startedAt) > STUCK_MS) return { status: "down", reason: "The last backup never finished", ...seen };
  if (Math.min(age(status.lastGoodAt), age(status.enabledAt)) > STALE_MS) {
    return { status: "down", reason: "No good backup since yesterday. Was the computer on at that time?", ...seen };
  }
  return { status: "ok", reason: null, ...seen };
}
