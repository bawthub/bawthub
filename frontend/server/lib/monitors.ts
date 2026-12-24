/**
 * TASK-1712 slice 1: durable monitor state for health checks.
 *
 * Each scheduled health run feeds every freshly probed check through a damped
 * up/down state machine (`failAfter` failures to go down, `recoverAfter`
 * successes to come back) and keeps one MonitorEpisode per outage. State and
 * episodes survive restarts.
 *
 * Dev and prod share this database and both run the health timer, so only
 * the server started with BAWTHUB_MONITORS_WRITER=1 writes; the other shows
 * what it wrote. With no writer the feature is dormant. Correctness doesn't depend on that setting: each check's
 * transition runs in one transaction under a transaction-scoped advisory lock
 * (Prisma pools connections, so a session lock could leak), and the unique
 * `openSlug` allows only one open episode per check.
 */

import { prisma } from "./prisma";
import { monitorSilenced, type HealthCheckConfig, type HealthStatus } from "@/lib/systemHealth";

export const DEFAULT_FAIL_AFTER = 3;
export const DEFAULT_RECOVER_AFTER = 2;

export type MonitorPhase = "up" | "down";
export type MonitorSnapshot = { state: MonitorPhase; streak: number; since: Date };
export type MonitorEvent = "open" | "close" | null;

export function monitorsWriterEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ["1", "true", "yes"].includes((env.BAWTHUB_MONITORS_WRITER ?? "").trim().toLowerCase());
}

/**
 * Pure damping step. A check never seen before starts up, so one failure at
 * startup isn't an outage. Degraded counts as a failure.
 */
export function nextMonitorState(
  prev: MonitorSnapshot | null,
  status: HealthStatus,
  config: Pick<HealthCheckConfig, "failAfter" | "recoverAfter">,
  now: Date,
): { next: MonitorSnapshot; event: MonitorEvent } {
  const current = prev ?? { state: "up" as const, streak: 0, since: now };
  const observed: MonitorPhase = status === "ok" ? "up" : "down";
  if (observed === current.state) return { next: { ...current, streak: 0 }, event: null };
  const streak = current.streak + 1;
  const needed = current.state === "up"
    ? config.failAfter ?? DEFAULT_FAIL_AFTER
    : config.recoverAfter ?? DEFAULT_RECOVER_AFTER;
  if (streak < needed) return { next: { ...current, streak }, event: null };
  return { next: { state: observed, streak: 0, since: now }, event: observed === "down" ? "open" : "close" };
}

export type MonitorObservation = { slug: string; status: HealthStatus; reason: string | null; config: HealthCheckConfig };

/** Stable 32-bit key for pg_try_advisory_xact_lock. */
function lockKey(slug: string): number {
  let h = 0x811c9dc5;
  for (const ch of `monitor:${slug}`) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
  return h | 0;
}

/**
 * Record one observation. Returns the event it caused, "stale" for evidence
 * no newer than what is recorded, or "busy" when another
 * writer holds this check's lock (that writer records the run instead).
 */
export async function recordObservation(obs: MonitorObservation, now = new Date()): Promise<MonitorEvent | "busy" | "stale"> {
  return prisma.$transaction(async (tx) => {
    const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${lockKey(obs.slug)}::int) AS locked`;
    if (!locked) return "busy";
    const row = await tx.monitorState.findUnique({ where: { slug: obs.slug } });
    // The lock orders transactions, not probes: an observation no newer than
    // the recorded one (a slow probe, or the other server's same run) is stale.
    if (row && row.checkedAt.getTime() >= now.getTime()) return "stale";
    const prev = row && (row.state === "up" || row.state === "down")
      ? { state: row.state as MonitorPhase, streak: row.streak, since: row.since } : null;
    // Muted or in maintenance, a failure doesn't move an up monitor toward
    // an outage; one already open stays open and can still recover.
    const held = obs.status !== "ok" && (!prev || prev.state === "up") && monitorSilenced(obs.config, now);
    const { next, event } = nextMonitorState(prev, held ? "ok" : obs.status, obs.config, now);
    const reason = obs.status === "ok" ? null : obs.reason;
    await tx.monitorState.upsert({
      where: { slug: obs.slug },
      create: { slug: obs.slug, state: next.state, streak: next.streak, since: next.since, checkedAt: now, lastReason: reason },
      update: { state: next.state, streak: next.streak, since: next.since, checkedAt: now, lastReason: reason },
    });
    if (event === "open") {
      // The unique openSlug makes a second open a no-op, not a second outage.
      const open = await tx.monitorEpisode.findUnique({ where: { openSlug: obs.slug } });
      if (!open) await tx.monitorEpisode.create({ data: { slug: obs.slug, openSlug: obs.slug, openedAt: now, firstError: reason, lastError: reason } });
    } else if (event === "close") {
      await tx.monitorEpisode.updateMany({ where: { openSlug: obs.slug }, data: { openSlug: null, closedAt: now } });
    } else if (next.state === "down" && reason) {
      await tx.monitorEpisode.updateMany({ where: { openSlug: obs.slug }, data: { lastError: reason } });
    }
    return event;
  });
}

/** Record a run's fresh observations; one check's failure doesn't stop the rest. */
export async function recordMonitorRun(observations: MonitorObservation[], now = new Date()): Promise<void> {
  for (const obs of observations) {
    try {
      await recordObservation(obs, now);
    } catch (error) {
      console.warn(`[monitors] ${obs.slug}: state write failed:`, error instanceof Error ? error.message : error);
    }
  }
}

/** Persisted `since` per slug, for the page once this server writes state. */
export async function monitorSince(slugs: string[]): Promise<Map<string, { state: string; since: Date }>> {
  const rows = await prisma.monitorState.findMany({ where: { slug: { in: slugs } }, select: { slug: true, state: true, since: true } });
  return new Map(rows.map((r) => [r.slug, { state: r.state, since: r.since }]));
}

/** Longer than several health runs, shorter than an outage worth remembering. */
const WRITER_QUIET_MS = 10 * 60_000;

/** Whether some server is recording runs now; every run records the built-in check. */
export async function monitorsRecentlyWritten(now = new Date()): Promise<boolean> {
  return !!(await prisma.monitorState.findFirst({
    where: { checkedAt: { gt: new Date(now.getTime() - WRITER_QUIET_MS) } }, select: { slug: true },
  }));
}

/** slug → its open episode id. */
export async function openEpisodes(slugs: string[]): Promise<Map<string, string>> {
  const rows = await prisma.monitorEpisode.findMany({ where: { openSlug: { in: slugs } }, select: { slug: true, id: true } });
  return new Map(rows.map((r) => [r.slug, r.id]));
}

/**
 * Per-row cadence: a row with `intervalSeconds` reuses its last result until
 * that long has passed. Process-local on purpose: it only spaces out probes.
 */
const lastProbe = new Map<string, number>();

export function probeDue(slug: string, config: HealthCheckConfig, nowMs: number): boolean {
  if (!config.intervalSeconds) return true;
  const last = lastProbe.get(slug);
  return last === undefined || nowMs - last >= config.intervalSeconds * 1000 - 1000;
}

export function noteProbed(slug: string, nowMs: number): void {
  lastProbe.set(slug, nowMs);
}

/** Test seam. */
export function resetProbeTimes(): void {
  lastProbe.clear();
}
