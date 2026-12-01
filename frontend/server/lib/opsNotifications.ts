/**
 * Validation for ops-job bell entries (TASK-1183). Pure; no database.
 *
 * llm-bawt posts one entry when an opted-in operation's job starts and one
 * when it finishes. The source is the ops system ("ops"), never the bot that
 * asked for the job, so the open chat never hides or auto-reads it.
 */
import type { NotificationSeverity } from "@/lib/notificationSeverity";
import { isWellFormedUserId } from "./identity/userDirectory";

export const OPS_BOT_ID = "ops";

const JOB_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PHASES = new Set(["started", "finished"]);
const STATES = new Set(["running", "succeeded", "failed", "timed_out", "cancelled", "lost"]);
const SEVERITY: Record<string, NotificationSeverity> = { info: "INFO", warning: "WARNING", critical: "CRITICAL" };

export type OpsNotification = {
  /** null: the job had no caller user; the route resolves the default recipients. */
  userId: string | null;
  botId: typeof OPS_BOT_ID;
  turnId: string;
  title: string;
  body: string;
  severity: NotificationSeverity;
  kind: "other";
  metadata: { type: "ops_job"; jobId: string; operation: string; phase: string; state: string };
};

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && [...trimmed].length <= max ? trimmed : null;
}

export function parseOpsNotification(raw: unknown): OpsNotification | { error: string } {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const jobId = typeof body.jobId === "string" && JOB_ID.test(body.jobId) ? body.jobId : null;
  const phase = typeof body.phase === "string" && PHASES.has(body.phase) ? body.phase : null;
  if (!jobId || !phase) return { error: "jobId and phase (started or finished) are required" };
  const rawUserId = body.userId ?? null;
  if (rawUserId !== null && !isWellFormedUserId(rawUserId)) return { error: "userId must be a valid user id or null" };
  const userId: string | null = rawUserId;
  const operation = typeof body.operation === "string" && SLUG.test(body.operation) ? body.operation : null;
  const state = typeof body.state === "string" && STATES.has(body.state) ? body.state : null;
  if (!operation || !state) return { error: "operation and state are required" };
  if ((phase === "started") !== (state === "running")) return { error: "phase and state disagree" };
  const severity = typeof body.severity === "string" ? SEVERITY[body.severity] : undefined;
  if (!severity) return { error: "severity must be info, warning or critical" };
  const title = text(body.title, 200);
  const message = text(body.body, 1000);
  if (!title || !message) return { error: "title and body are required" };
  return {
    userId, botId: OPS_BOT_ID, turnId: `ops-job-${jobId}-${phase}`, title, body: message, severity, kind: "other",
    metadata: { type: "ops_job", jobId, operation, phase, state },
  };
}
