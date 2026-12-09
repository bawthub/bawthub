/**
 * TASK-1712 slice 3: wake a bot when a monitor's outage opens, is still open
 * every 12 h, and ends.
 *
 * Each wake is a durable inter-bot delivery in the existing service-caller
 * form (taskDispatchDeliveryBody: a notice in the woken bot's own thread,
 * shown as System, TASK-2927), never as the configured user; System has no
 * reply channel, so the bot doesn't try to answer it. Its trigger id is derived from the episode and wake
 * kind, so a retry or the other server sending the same wake is one delivery.
 *
 * When the bot can't be reached (not durable, refused, outcome uncertain, or
 * llm-bawt itself down) the episode keeps the error and a later run retries
 * with the same id. The health bell shows the outage either way.
 *
 * Runs only on the monitor writer (BAWTHUB_MONITORS_WRITER).
 */
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { resolveLlmUrl } from "./llmUrl";
import { submitTaskDispatchDelivery, type TaskDispatchSubmission, type TaskDispatchDeliveryRequest } from "./taskDispatchDelivery";
import { monitorSilenced, type HealthCheckConfig } from "@/lib/systemHealth";

export const REMIND_AFTER_MS = 12 * 3600_000;
export const WAKE_RETRY_MS = 5 * 60_000;

export type WakeEpisode = {
  id: string;
  slug: string;
  openedAt: Date;
  closedAt: Date | null;
  firstError: string | null;
  lastError: string | null;
  notifiedAt: Date | null;
  notifyCount: number;
  recoveryNotifiedAt: Date | null;
  wakeError: string | null;
  wakeAttemptAt: Date | null;
};

export type WakeKind = "open" | "remind" | "close";

/** What, if anything, this episode should send now. */
export function wakeDue(episode: WakeEpisode, nowMs: number): { kind: WakeKind; key: string } | null {
  if (episode.wakeError && episode.wakeAttemptAt && nowMs - episode.wakeAttemptAt.getTime() < WAKE_RETRY_MS) return null;
  const base = `monitor:${episode.slug}:${episode.id}`;
  if (episode.closedAt) {
    // Recovery is news only to a bot that was told about the outage.
    return episode.notifyCount > 0 && !episode.recoveryNotifiedAt ? { kind: "close", key: `${base}:close` } : null;
  }
  if (episode.notifyCount === 0) return { kind: "open", key: `${base}:open` };
  if (episode.notifiedAt && nowMs - episode.notifiedAt.getTime() >= REMIND_AFTER_MS) {
    return { kind: "remind", key: `${base}:remind:${episode.notifyCount}` };
  }
  return null;
}

/** A stable UUID for a wake key: llm-bawt dedupes on the trigger id. */
export function wakeTriggerId(key: string): string {
  const h = createHash("sha256").update(key, "utf8").digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

export function wakeMessage(kind: WakeKind, episode: WakeEpisode, check: { name: string; slug: string }, runbook?: string, now = new Date()): string {
  const who = `${check.name} (${check.slug})`;
  const lines = kind === "close"
    ? [`[Monitor recovered] ${who} is back up at ${iso(episode.closedAt ?? now)}; it was down from ${iso(episode.openedAt)}.`,
      "No action needed unless you were mid-fix."]
    : [
      `[Monitor ${kind === "open" ? "alert" : "still down"}] ${who} has been down since ${iso(episode.openedAt)}.`,
      `Last error: ${episode.lastError ?? episode.firstError ?? "unknown"}`,
      ...(runbook ? [`Runbook: ${runbook}`] : []),
      "Investigate and report what you find. Any change to a service still goes through ops and its approvals; this notice grants nothing.",
    ];
  lines.push("This is an automated system notice; there is no sender to reply to.");
  return lines.join("\n");
}

/** A row of llm-bawt's GET /v1/bots/available (the bots_list_available read). */
export type AvailableBot = { slug: string; state?: { turn?: { kind?: string } | null; queued_deliveries?: { count?: number } | null } };

/**
 * The capability holder to wake: idle first, then the shortest queue, then
 * slug order. llm-bawt owns the tag-to-capability mapping and visibility.
 */
export function pickHolder(bots: AvailableBot[]): string | null {
  const rank = (b: AvailableBot) => [b.state?.turn?.kind === "idle" ? 0 : 1, b.state?.queued_deliveries?.count ?? 0] as const;
  const sorted = [...bots].sort((a, b) => {
    const [ia, qa] = rank(a), [ib, qb] = rank(b);
    return ia - ib || qa - qb || a.slug.localeCompare(b.slug);
  });
  return sorted[0]?.slug ?? null;
}

export async function fetchHolders(capability: string): Promise<AvailableBot[]> {
  const llmUrl = await resolveLlmUrl();
  const response = await fetch(`${llmUrl.replace(/\/+$/, "")}/v1/bots/available?capability=${encodeURIComponent(capability)}`, {
    signal: AbortSignal.timeout(5000), cache: "no-store",
  });
  if (!response.ok) throw new Error(`bot availability HTTP ${response.status}`);
  const body = await response.json() as { bots?: AvailableBot[] };
  return Array.isArray(body.bots) ? body.bots : [];
}

type Deps = {
  submit?: (req: TaskDispatchDeliveryRequest) => Promise<TaskDispatchSubmission>;
  holders?: (capability: string) => Promise<AvailableBot[]>;
  now?: () => Date;
};

function failureText(result: Exclude<TaskDispatchSubmission, { kind: "queued" }>): string {
  if (result.kind === "not_durable") return "target bot has no durable agent turn";
  return result.reason.slice(0, 500);
}

/**
 * The exact request of a wake that has been attempted but not confirmed.
 * llm-bawt binds a trigger id to its request digest, so a retry must resend
 * these bytes unchanged until one attempt is accepted.
 */
export type PendingWake = { kind: WakeKind; key: string; botId: string; userId: string; triggerMessageId: string; message: string };

function pendingWake(value: unknown): PendingWake | null {
  if (!value || typeof value !== "object") return null;
  const p = value as Record<string, unknown>;
  const ok = (p.kind === "open" || p.kind === "remind" || p.kind === "close")
    && ["key", "botId", "userId", "triggerMessageId", "message"].every((k) => typeof p[k] === "string");
  return ok ? (p as PendingWake) : null;
}

/** Send every due wake for open and just-closed episodes of checks with `wake`. */
export async function sendMonitorWakes(
  checks: { slug: string; name: string; config: HealthCheckConfig }[],
  deps: Deps = {},
): Promise<void> {
  const bySlug = new Map(checks.filter((c) => c.config.wake).map((c) => [c.slug, c]));
  if (bySlug.size === 0) return;
  const now = (deps.now ?? (() => new Date()))();
  const submit = deps.submit ?? (async (req) => submitTaskDispatchDelivery(await resolveLlmUrl(), req));
  const episodes = await prisma.monitorEpisode.findMany({
    where: {
      slug: { in: [...bySlug.keys()] },
      OR: [
        { openSlug: { not: null } },
        { closedAt: { not: null }, notifyCount: { gt: 0 }, recoveryNotifiedAt: null },
        // An attempt whose outcome is unknown is reconciled even after closure.
        { wakePending: { not: Prisma.AnyNull } },
      ],
    },
  });
  for (const episode of episodes) {
    const check = bySlug.get(episode.slug)!;
    const wake = check.config.wake!;
    let pending = pendingWake(episode.wakePending);
    if (pending) {
      if (episode.wakeAttemptAt && now.getTime() - episode.wakeAttemptAt.getTime() < WAKE_RETRY_MS) continue;
      // Silence pauses an unsent alert too; the frozen envelope resumes unchanged after.
      if (pending.kind !== "close" && monitorSilenced(check.config, now)) continue;
    } else {
      const due = wakeDue(episode, now.getTime());
      if (!due) continue;
      // A silenced check sends no alert or reminder; recovery news still goes out.
      if (due.kind !== "close" && monitorSilenced(check.config, now)) continue;
      let botId = episode.wakeBotId ?? wake.bot ?? null;
      if (!botId && wake.capability) {
        try {
          botId = pickHolder(await (deps.holders ?? fetchHolders)(wake.capability));
          if (!botId) throw new Error(`no available bot holds ${wake.capability}`);
        } catch (error) {
          const reason = `${due.kind}: ${(error instanceof Error ? error.message : String(error)).slice(0, 500)}`;
          await prisma.monitorEpisode.updateMany({ where: { id: episode.id, wakePending: { equals: Prisma.AnyNull } }, data: { wakeError: reason, wakeAttemptAt: now } });
          console.warn(`[monitors] ${episode.slug}: ${reason}`);
          continue;
        }
      }
      if (!botId) continue;
      pending = {
        kind: due.kind, key: due.key, botId, userId: wake.user, triggerMessageId: wakeTriggerId(due.key),
        message: wakeMessage(due.kind, episode, check, wake.runbook, now),
      };
    }
    // Freeze the envelope before sending; compare-and-set on the counters it
    // was planned from so a second writer can't send a different one.
    const planned = { id: episode.id, notifyCount: episode.notifyCount, recoveryNotifiedAt: episode.recoveryNotifiedAt };
    const frozen = await prisma.monitorEpisode.updateMany({
      where: { ...planned, wakeAttemptAt: episode.wakeAttemptAt },
      data: { wakePending: pending, wakeAttemptAt: now },
    });
    if (frozen.count === 0) continue;
    let result: TaskDispatchSubmission;
    try {
      result = await submit({
        botId: pending.botId, userId: pending.userId, triggerMessageId: pending.triggerMessageId,
        message: pending.message, origin: "manual", systemNotice: true,
      });
    } catch (error) {
      result = { kind: "uncertain", reason: error instanceof Error ? error.message : String(error) };
    }
    if (result.kind === "queued") {
      const settled = { wakePending: Prisma.DbNull, wakeBotId: pending.botId, wakeDeliveryId: result.receipt.deliveryId, wakeError: null };
      await prisma.monitorEpisode.updateMany({
        where: planned,
        data: pending.kind === "close"
          ? { ...settled, recoveryNotifiedAt: now }
          : { ...settled, notifiedAt: now, notifyCount: { increment: 1 } },
      });
    } else {
      await prisma.monitorEpisode.updateMany({ where: planned, data: { wakeError: `${pending.kind}: ${failureText(result)}` } });
      console.warn(`[monitors] ${episode.slug}: ${pending.kind} wake to ${pending.botId} not delivered: ${failureText(result)}`);
    }
  }
}
