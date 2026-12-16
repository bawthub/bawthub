/**
 * TASK-3335: the homepage "Look at" list. Up to LOOK_AT_CAP short lines a
 * coordinator bot sets for one user, each with an optional app link.
 *
 * Stored as one UserPreference row per user (key LOOK_AT_PREF_KEY), so no
 * table of its own. Writes take a per-user transaction lock and publish
 * `look_at_changed` with the whole active list; open windows write it into
 * their cache. Dismissed items stay (newest few) so the coordinator can see
 * what the user already looked at, and so Undo can bring one back.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { publishLookAtChanged } from "./taskWrites/publish";
import { LOOK_AT_CAP, parseLookAtInput, type LookAtItem } from "@/lib/lookAt";

export const LOOK_AT_PREF_KEY = "home.lookAt";
/** Dismissed items kept for the coordinator's read and for Undo. */
const DISMISSED_KEPT = 8;

export class LookAtError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409) { super(message); }
}

function parseItems(raw: string | null | undefined): LookAtItem[] {
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    const items = parsed && Array.isArray(parsed.items) ? parsed.items : [];
    return items.filter((item: unknown): item is LookAtItem => {
      const i = item as LookAtItem | null;
      return !!i && typeof i.id === "string" && typeof i.text === "string";
    });
  } catch {
    return [];
  }
}

export const activeItems = (items: LookAtItem[]) => items.filter((item) => !item.dismissedAt);

async function readIn(tx: Prisma.TransactionClient, entityId: string): Promise<LookAtItem[]> {
  const row = await tx.userPreference.findUnique({ where: { entityId_key: { entityId, key: LOOK_AT_PREF_KEY } } });
  return parseItems(row?.value);
}

export async function readLookAt(entityId: string): Promise<LookAtItem[]> {
  return readIn(prisma, entityId);
}

/** Read-modify-write one user's list under a per-user lock, then publish it. */
async function mutate(entityId: string, change: (items: LookAtItem[]) => LookAtItem[], dryRun = false): Promise<LookAtItem[]> {
  const saved = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${LOOK_AT_PREF_KEY}:${entityId}`}))`;
    const next = change(await readIn(tx, entityId));
    const dismissed = next.filter((item) => item.dismissedAt)
      .sort((a, b) => (b.dismissedAt ?? "").localeCompare(a.dismissedAt ?? ""))
      .slice(0, DISMISSED_KEPT);
    const kept = next.filter((item) => !item.dismissedAt || dismissed.includes(item));
    if (dryRun) return kept;
    const value = JSON.stringify({ items: kept });
    await tx.userPreference.upsert({
      where: { entityId_key: { entityId, key: LOOK_AT_PREF_KEY } },
      create: { entityId, key: LOOK_AT_PREF_KEY, value },
      update: { value },
    });
    return kept;
  });
  if (dryRun) return saved;
  await publishLookAtChanged({ _type: "look_at_changed", user_id: entityId, at: Date.now(), items: activeItems(saved) });
  return saved;
}

/**
 * Replace the active list (an empty list clears it). An item whose text and
 * link match a current one keeps its id, so a window's row doesn't flicker.
 * The cap and item shape are checked before anything is written.
 */
export async function replaceLookAt(entityId: string, input: unknown, setBy: string): Promise<LookAtItem[]> {
  const parsed = parseLookAtInput(input);
  if ("error" in parsed) throw new LookAtError(parsed.error, 400);
  const wanted = parsed.items;
  return mutate(entityId, (items) => {
    const now = new Date().toISOString();
    const current = activeItems(items);
    const next = wanted.map(({ text, link }) =>
      current.find((item) => item.text === text && item.link === link)
        ?? { id: randomUUID(), text, link, setBy, setAt: now, dismissedAt: null });
    // Replaced active items simply go; dismissed history stays.
    return [...next, ...items.filter((item) => item.dismissedAt)];
  });
}

/**
 * The user marks an item looked at (or Undo brings it back). `dryRun` (a
 * bot-driven browser, lib/automationSession) answers without saving.
 */
export function setLookAtDismissed(entityId: string, id: string, dismissed: boolean, dryRun = false): Promise<LookAtItem[]> {
  return mutate(entityId, (items) => {
    const item = items.find((candidate) => candidate.id === id);
    if (!item) throw new LookAtError("no such item", 404);
    if (dismissed) {
      if (!item.dismissedAt) item.dismissedAt = new Date().toISOString();
      return items;
    }
    if (!item.dismissedAt) return items;
    if (activeItems(items).length >= LOOK_AT_CAP) throw new LookAtError("the list is already full", 409);
    item.dismissedAt = null;
    // Back at the end of the active items, before the dismissed history.
    return [...activeItems(items.filter((i) => i !== item)), item, ...items.filter((i) => i !== item && i.dismissedAt)];
  }, dryRun);
}
