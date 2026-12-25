/**
 * TASK-2717: a production server records its own release when it boots.
 * Off unless the install turns on `recordUpdates` (PUT
 * /api/tasks/releases/settings): it is for people who build BawtHub with
 * BawtHub, and everyone else's Releases page holds their own releases.
 *
 * Every prod release (daily or off-cycle) ends with this server starting on a
 * new baked `release.json`, so boot is the one point every path shares. Dev/HMR
 * has no release.json and does nothing. Idempotent: a restart of an already
 * recorded release changes nothing.
 *
 * Shipping v{version}:
 *  - the earliest PLANNED release becomes this release if no release has this
 *    name yet, keeping the cards owners tagged to it;
 *  - cards completed since the previous release and tagged to none are added;
 *  - the next PLANNED release (patch + 1) is created for owners to tag.
 */
import type { PrismaClient } from "@prisma/client";
import { prisma } from "./prisma";
import { shipRelease, type ReleaseView } from "./releases";
import type { ReleaseInfo } from "./releaseInfo";

/** When nothing was released before, look back this far for landed cards. */
const FIRST_RELEASE_LOOKBACK_MS = 24 * 60 * 60 * 1000;

const SETTING = { entityId_key: { entityId: "_global", key: "releases.recordUpdates" } };

export async function readRecordUpdates(db: PrismaClient = prisma): Promise<boolean> {
  return (await db.userPreference.findUnique({ where: SETTING }))?.value === "true";
}

export async function writeRecordUpdates(on: boolean, db: PrismaClient = prisma): Promise<void> {
  const value = String(on);
  await db.userPreference.upsert({ where: SETTING, create: { ...SETTING.entityId_key, value }, update: { value } });
}

export function releaseName(version: string): string | null {
  const v = version.trim().replace(/^v/i, "");
  return /^\d+\.\d+\.\d+$/.test(v) ? `v${v}` : null;
}

export function nextReleaseName(name: string): string {
  const [major, minor, patch] = name.slice(1).split(".").map(Number);
  return `v${major}.${minor}.${patch + 1}`;
}

export async function recordBootRelease(
  info: ReleaseInfo | null, now = new Date(), db: PrismaClient = prisma, ship = shipRelease,
): Promise<{ shipped: ReleaseView; next: ReleaseView | null } | null> {
  const name = info ? releaseName(info.version) : null;
  if (!name || !(await readRecordUpdates(db))) return null;
  const existing = await db.release.findUnique({ where: { name } });
  if (existing?.status === "RELEASED") return null;

  if (!existing) {
    const planned = await db.release.findFirst({
      where: { status: "PLANNED" }, orderBy: [{ targetAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
    });
    if (planned) await db.release.update({ where: { id: planned.id }, data: { name } });
    else await db.release.create({ data: { name } });
  }

  const previous = await db.release.findFirst({
    where: { status: "RELEASED", releasedAt: { not: null } }, orderBy: { releasedAt: "desc" },
  });
  const since = previous?.releasedAt ?? new Date(now.getTime() - FIRST_RELEASE_LOOKBACK_MS);
  // TASK-2743: AgentTask has no completion timestamp; the status-change
  // activity records when a card was completed.
  const completions = await db.agentActivity.findMany({
    where: { type: "task.status_changed", meta: { path: ["to"], equals: "COMPLETED" }, createdAt: { gt: since, lte: now }, taskId: { not: null } },
    select: { taskId: true }, take: 2000,
  });
  const ids = [...new Set(completions.map((c) => c.taskId!))];
  const landed = ids.length ? await db.agentTask.findMany({
    where: { id: { in: ids }, status: "COMPLETED", releases: { none: {} } },
    select: { shortId: true }, take: 500,
  }) : [];

  return ship(name, {
    releasedAt: now,
    versions: [{ component: "frontend", version: name.slice(1) }],
    tasks: landed.map((t) => ({ task: t.shortId.toUpperCase(), components: [] })),
    next: { name: nextReleaseName(name), targetAt: null },
  }, db);
}
