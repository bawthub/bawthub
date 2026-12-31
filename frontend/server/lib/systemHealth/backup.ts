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
  if (!dir) return null;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(await fs.readFile(path.join(dir, "public", "backup.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (data?.schema !== "bawthub.backup/v1" || data.enabled !== true) return null;
  const text = (key: string) => (typeof data[key] === "string" ? (data[key] as string).slice(0, 500) : null);
  return { state: text("state"), message: text("message"), startedAt: text("started_at"), enabledAt: text("enabled_at"), lastGoodAt: text("last_good_at") };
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
