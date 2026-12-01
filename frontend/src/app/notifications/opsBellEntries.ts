import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { jobHref, operationLabel, operationPhase, operationSucceeded, operationTerminal } from "../system/liveOpsJobs";
import { MAX_NOTIFICATION_HISTORY, type NotificationEvent, type NotificationTone } from "./useNotificationStore";

export interface OpsBellEntry {
  id: string;
  summary: string;
  tone: NotificationTone;
  action: { label: string; href: string };
  createdAt: number;
  active: boolean;
}

export const MAX_RECENT_OPS_BELL_ENTRIES = 5;

/** One current entry per job; durable and poll receipts remain in Events. */
export function opsBellEntries(history: readonly NotificationEvent[], observed: readonly OpsJob[]): OpsBellEntry[] {
  const entries = new Map<string, OpsBellEntry>();
  for (const event of history) {
    if (event.source !== "ops" || !event.dedupeKey?.startsWith("ops-job:")) continue;
    const id = event.dedupeKey.slice("ops-job:".length);
    entries.set(id, {
      id, summary: event.message, tone: event.tone, createdAt: event.createdAt,
      action: { label: "Details", href: jobHref(id) }, active: false,
    });
  }
  // The live-jobs endpoint includes authoritative release state, unlike the
  // durable parent-job receipt (a successful build is not a deployed release).
  for (const job of observed) {
    const terminal = operationTerminal(job);
    const waiting = job.release?.state === "awaiting_deploy_approval";
    const requester = job.caller?.bot_id || job.caller?.user_id || job.caller?.actor || "system";
    entries.set(job.id, {
      id: job.id,
      summary: `${operationLabel(job.operation)} · ${operationPhase(job)} · by ${requester}`,
      tone: !terminal ? "info" : operationSucceeded(job) ? "success" : "error",
      action: waiting ? { label: "Review approval", href: "/ops/approvals?tab=pending" }
        : { label: "Details", href: jobHref(job.id) },
      createdAt: Date.parse(job.finished_at ?? job.submitted_at ?? "") || 0,
      active: !terminal,
    });
  }
  let recentCount = 0;
  return [...entries.values()]
    .sort((a, b) => Number(b.active) - Number(a.active) || b.createdAt - a.createdAt)
    .filter(entry => entry.active || recentCount++ < MAX_RECENT_OPS_BELL_ENTRIES)
    .slice(0, MAX_NOTIFICATION_HISTORY);
}
