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
import { llmFetch } from "./llmFetch";
import { prisma } from "./prisma";
import { publishLookAtChanged } from "./taskWrites/publish";
import { withCards } from "./playgroundTasks";
import { artifactIdFromLink } from "@/lib/playgroundPath";
import { isReviewItemId, lookAtTaskRef } from "@/lib/lookAt";
import { LOOK_AT_CAP, LOOK_AT_PREF_KEY, parseLookAtInput, reviewLookAtItems, type LookAtItem, type ReviewCardLinks } from "@/lib/lookAt";

/** Dismissed items kept for the coordinator's read and for Undo. */
const DISMISSED_KEPT = 8;

export class LookAtError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409) { super(message); }
}

/** Review item ids the user dismissed, kept so they stay hidden (TASK-3630). */
const REVIEW_DISMISSED_KEPT = 50;

/** A line hidden because the user approved the Playground item it opens. */
interface ApprovedLine { id: string; artifact: string }

/** One user's stored state: coordinator items, dismissed review item ids, and which of both an approval hid. */
interface Stored { items: LookAtItem[]; reviewDismissed: string[]; approved: ApprovedLine[] }

function parseStored(raw: string | null | undefined): Stored {
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    const items = parsed && Array.isArray(parsed.items) ? parsed.items : [];
    const dismissed = parsed && Array.isArray(parsed.reviewDismissed) ? parsed.reviewDismissed : [];
    const approved = parsed && Array.isArray(parsed.approved) ? parsed.approved : [];
    return {
      items: items.filter((item: unknown): item is LookAtItem => {
        const i = item as LookAtItem | null;
        return !!i && typeof i.id === "string" && typeof i.text === "string";
      }),
      reviewDismissed: dismissed.filter((id: unknown): id is string => typeof id === "string"),
      approved: approved.filter((line: unknown): line is ApprovedLine => {
        const l = line as ApprovedLine | null;
        return !!l && typeof l.id === "string" && typeof l.artifact === "string";
      }),
    };
  } catch {
    return { items: [], reviewDismissed: [], approved: [] };
  }
}

export const activeItems = (items: LookAtItem[]) => items.filter((item) => !item.dismissedAt);

async function readIn(tx: Prisma.TransactionClient, entityId: string): Promise<Stored> {
  const row = await tx.userPreference.findUnique({ where: { entityId_key: { entityId, key: LOOK_AT_PREF_KEY } } });
  return parseStored(row?.value);
}

/** The coordinator's items for one user, active and recently dismissed. */
export async function readLookAt(entityId: string): Promise<LookAtItem[]> {
  return (await readIn(prisma, entityId)).items;
}

/**
 * TASK-3630: every NEEDS_USER card waiting on a Playground item, as Look at items.
 * They are derived, never stored, so they can't be forgotten and leave when
 * the card leaves NEEDS_USER. The cap applies only to coordinator items.
 */
export async function readReviewItems(): Promise<LookAtItem[]> {
  const cards = await prisma.agentTask.findMany({
    where: { status: "NEEDS_USER", archivedAt: null },
    select: { shortId: true, title: true, checkLinks: true, updatedAt: true, agentBotId: true },
    orderBy: { updatedAt: "asc" },
  });
  return reviewLookAtItems(cards.map((card): ReviewCardLinks => ({ ...card, updatedAt: card.updatedAt.toISOString() })));
}

/** `user artifactId` to whether that user has the item. It never changes hands, so each is asked once. */
const canOpen = new Map<string, boolean>();
const CAN_OPEN_KEPT = 5000;

const askArtifact = (entityId: string, id: string) =>
  llmFetch(null, `/v1/playground/${encodeURIComponent(id)}?${new URLSearchParams({ user: entityId })}`, { timeoutMs: 5000 });

/** Coordinator items with the card each belongs to: the one it links to, or its Playground item's. */
async function withTasks(entityId: string, items: LookAtItem[]): Promise<LookAtItem[]> {
  return Promise.all(items.map(async (item) => {
    const linked = lookAtTaskRef(item.link);
    const id = item.link && artifactIdFromLink(item.link, "http://app.invalid/");
    if (linked || !id) return { ...item, task: linked };
    const artifact: { id: string; task_id?: unknown } = { id };
    try {
      const response = await askArtifact(entityId, id);
      if (response.status === 200) artifact.task_id = ((await response.json()) as { task_id?: unknown } | null)?.task_id;
    } catch { /* The cards naming it may still say. */ }
    await withCards([artifact]);
    return { ...item, task: typeof artifact.task_id === "string" ? artifact.task_id : null };
  }));
}

/** Whether this user has the Playground item a line opens. Only llm-bawt's own "not found" hides the line. */
async function opensFor(entityId: string, link: string | null): Promise<boolean> {
  const id = link && artifactIdFromLink(link, "http://app.invalid/");
  if (!id) return true;
  const key = `${entityId} ${id}`;
  const known = canOpen.get(key);
  if (known !== undefined) return known;
  try {
    const { status } = await askArtifact(entityId, id);
    if (status !== 200 && status !== 404) return true;
    if (canOpen.size >= CAN_OPEN_KEPT) canOpen.clear();
    canOpen.set(key, status === 200);
    return status === 200;
  } catch {
    return true;
  }
}

/** The review items one user can act on: a mockup sent to someone else won't open for them (TASK-4308). */
export async function reviewItemsFor(entityId: string): Promise<LookAtItem[]> {
  const items = await readReviewItems();
  const opens = await Promise.all(items.map((item) => opensFor(entityId, item.link)));
  return items.filter((_, index) => opens[index]);
}

/** A user's list as it stood at `at`. */
export interface LookAtNow { at: number; items: LookAtItem[]; dismissed: LookAtItem[] }

const lookAtNow = async (entityId: string, at: number, stored: Stored, review: LookAtItem[]): Promise<LookAtNow> =>
  ({ at, items: withReview(stored, await withTasks(entityId, activeItems(stored.items)), review), dismissed: stored.items.filter((item) => item.dismissedAt) });

/**
 * What the home page shows: active coordinator items, then undismissed review
 * items. `at` is taken before anything is read and windows keep the newest, so
 * a read that finishes late can't bring back a line dismissed meanwhile.
 */
export async function readActiveLookAt(entityId: string): Promise<LookAtNow> {
  const at = Date.now();
  const [stored, review] = await Promise.all([readIn(prisma, entityId), reviewItemsFor(entityId)]);
  return lookAtNow(entityId, at, stored, review);
}

/** Send one user's open windows the list as it is now. */
async function publishNow(entityId: string): Promise<LookAtNow> {
  const now = await readActiveLookAt(entityId);
  await publishLookAtChanged({ _type: "look_at_changed", user_id: entityId, at: now.at, items: now.items });
  return now;
}

function withReview(stored: Stored, own: LookAtItem[], review: LookAtItem[]): LookAtItem[] {
  const shown = new Set(own.map((item) => item.link));
  return [...own, ...review.filter((item) => !stored.reviewDismissed.includes(item.id) && !shown.has(item.link))];
}

/** Read-modify-write one user's list under a per-user lock, then publish it. */
async function mutate(entityId: string, change: (items: LookAtItem[], stored: Stored) => LookAtItem[], dryRun = false): Promise<LookAtNow> {
  const saved = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${LOOK_AT_PREF_KEY}:${entityId}`}))`;
    const stored = await readIn(tx, entityId);
    const next = change(stored.items, stored);
    const dismissed = next.filter((item) => item.dismissedAt)
      .sort((a, b) => (b.dismissedAt ?? "").localeCompare(a.dismissedAt ?? ""))
      .slice(0, DISMISSED_KEPT);
    const reviewDismissed = stored.reviewDismissed.slice(-REVIEW_DISMISSED_KEPT);
    const hidden = new Set([...reviewDismissed, ...dismissed.map((item) => item.id)]);
    const kept: Stored = {
      items: next.filter((item) => !item.dismissedAt || dismissed.includes(item)),
      reviewDismissed,
      approved: stored.approved.filter((line) => hidden.has(line.id)),
    };
    if (dryRun) return kept;
    const value = JSON.stringify(kept);
    await tx.userPreference.upsert({
      where: { entityId_key: { entityId, key: LOOK_AT_PREF_KEY } },
      create: { entityId, key: LOOK_AT_PREF_KEY, value },
      update: { value },
    });
    return kept;
  });
  return dryRun ? lookAtNow(entityId, Date.now(), saved, await reviewItemsFor(entityId)) : publishNow(entityId);
}

/**
 * Replace the active list (an empty list clears it). An item that matches a
 * current one keeps its id, so a window's row doesn't flicker.
 * The cap and item shape are checked before anything is written.
 */
export async function replaceLookAt(entityId: string, input: unknown, setBy: string): Promise<LookAtNow> {
  const parsed = parseLookAtInput(input);
  if ("error" in parsed) throw new LookAtError(parsed.error, 400);
  const wanted = parsed.items;
  return mutate(entityId, (items) => {
    const now = new Date().toISOString();
    const current = activeItems(items);
    const next = wanted.map(({ text, ask, link }) =>
      current.find((item) => item.text === text && (item.ask ?? null) === ask && item.link === link)
        ?? { id: randomUUID(), text, ask, link, setBy, setAt: now, dismissedAt: null });
    // Replaced active items simply go; dismissed history stays.
    return [...next, ...items.filter((item) => item.dismissedAt)];
  });
}

/**
 * The user marks an item looked at (or Undo brings it back). `dryRun` (a
 * bot-driven browser, lib/automationSession) answers without saving.
 */
export function setLookAtDismissed(entityId: string, id: string, dismissed: boolean, dryRun = false): Promise<LookAtNow> {
  return mutate(entityId, (items, stored) => {
    // The user's own tick stays, whatever happens to the item.
    stored.approved = stored.approved.filter((line) => line.id !== id);
    if (isReviewItemId(id)) {
      // A review item is hidden by id; its id changes with its link, so a new link shows again.
      stored.reviewDismissed = stored.reviewDismissed.filter((other) => other !== id);
      if (dismissed) stored.reviewDismissed.push(id);
      return items;
    }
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

const opensArtifact = (item: LookAtItem, artifactId: string) =>
  !!item.link && artifactIdFromLink(item.link, "http://app.invalid/") === artifactId;

/** The user approved a Playground item's latest version: every line that links to it is done (TASK-4144). */
export async function dismissLookAtArtifact(entityId: string, artifactId: string): Promise<void> {
  const opens = (item: LookAtItem) => opensArtifact(item, artifactId);
  const [stored, derived] = await Promise.all([readIn(prisma, entityId), readReviewItems()]);
  // Also a review line hidden behind a coordinator's line for the same item, or it would take its place.
  const review = derived.filter(opens).map((item) => item.id);
  if (review.length === 0 && !activeItems(stored.items).some(opens)) return;
  await mutate(entityId, (items, stored) => {
    stored.reviewDismissed = [...stored.reviewDismissed.filter((id) => !review.includes(id)), ...review];
    const own = items.filter((item) => !item.dismissedAt && opens(item));
    const now = new Date().toISOString();
    for (const item of own) item.dismissedAt = now;
    const ids = [...review, ...own.map((item) => item.id)];
    stored.approved = [...stored.approved.filter((line) => !ids.includes(line.id)), ...ids.map((id) => ({ id, artifact: artifactId }))];
    return items;
  });
}

/** A bot sent a new version of an approved item: the lines the approval hid ask again. */
export async function restoreRevisedLookAt(entityId: string, artifactId: string): Promise<void> {
  if (!(await readIn(prisma, entityId)).approved.some((line) => line.artifact === artifactId)) return;
  await mutate(entityId, (items, stored) => {
    const back = new Set(stored.approved.filter((line) => line.artifact === artifactId).map((line) => line.id));
    stored.reviewDismissed = stored.reviewDismissed.filter((id) => !back.has(id));
    for (const item of items) {
      const active = activeItems(items);
      // The coordinator may have listed it again, or filled the list, since.
      if (back.has(item.id) && active.length < LOOK_AT_CAP && !active.some((other) => opensArtifact(other, artifactId))) item.dismissedAt = null;
    }
    return items;
  });
}

/**
 * TASK-3630: after a task write, re-send each user's list when the set of
 * review items changed (a card entered or left NEEDS_USER, or what its row shows changed).
 * Users without a stored list get theirs on their next load or resync.
 */
let lastReviewKey: string | null = null;
let pending: Promise<void> | null = null;

export function refreshReviewLookAt(): Promise<void> {
  pending ??= (async () => {
    await Promise.resolve();
    pending = null;
    const review = await readReviewItems();
    const key = JSON.stringify(review);
    if (key === lastReviewKey) return;
    lastReviewKey = key;
    const rows = await prisma.userPreference.findMany({ where: { key: LOOK_AT_PREF_KEY }, select: { entityId: true, value: true } });
    // Read after the dismissals: one missing here belongs to a card that has left NEEDS_USER.
    const waiting = new Set((await readReviewItems()).map((item) => item.id));
    for (const row of rows) {
      const gone = parseStored(row.value).reviewDismissed.filter((id) => !waiting.has(id));
      if (gone.length === 0) {
        await publishNow(row.entityId);
        continue;
      }
      // The next time that card asks, the line shows again. This publishes too.
      await mutate(row.entityId, (items, stored) => {
        stored.reviewDismissed = stored.reviewDismissed.filter((id) => !gone.includes(id));
        return items;
      });
    }
  })();
  return pending;
}
