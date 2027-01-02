/**
 * TASK-2694: Jira-style releases.
 *
 * A release is one daily ship, named by its version ("0.1.139"). It starts
 * PLANNED with a target time; cards are tagged with it (and the component
 * images each one changes) so the next release shows its goal ahead of time.
 * The release job ships it: RELEASED with the time it went out and the
 * version of every component image, optionally tagging cards that landed
 * without a plan and creating the next planned release in the same step.
 *
 * TASK-4253: a release's code can be picked hours before it ships while work
 * keeps landing. Picking sorts the cards by their commits and creates the next
 * planned release, which takes everything that lands from then on.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./prisma";

/**
 * The shipped images (the public packages) plus the installer bundle.
 * llm-bawt publishes the same names to bots: ReleaseComponent in
 * src/llm_bawt/mcp_server/task_step_types.py. A test in each repo pins them.
 */
export const RELEASE_COMPONENTS = [
  "app", "agent-bridge", "ops-worker", "embed", "frontend",
  "voice-backend", "pocket-tts", "cpu-stt", "moshi-server", "docconv", "installer",
] as const;
export type ReleaseComponentName = (typeof RELEASE_COMPONENTS)[number];

const NAME_RE = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,127}$/;
const TASK_SHORT_RE = /^TASK-\d+$/i;
/** Most cards one call may tag: far above a real day, bounded for the IN list. */
export const RELEASE_MAX_TASKS = 500;

export class ReleaseInputError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) { super(message); }
}

export type ComponentVersion = { component: ReleaseComponentName; version: string };
export type TaskTag = { task: string; components: ReleaseComponentName[] };

// ── validation (pure) ────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function parseName(v: unknown): string {
  if (typeof v !== "string" || !NAME_RE.test(v)) throw new ReleaseInputError("name must be a version like 0.1.139");
  return v;
}

export function parseTime(v: unknown, field: string): Date | null {
  if (v === undefined || v === null) return null;
  const d = typeof v === "string" ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) throw new ReleaseInputError(`${field} must be an ISO time`);
  return d;
}

export function parseComponents(v: unknown): ReleaseComponentName[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new ReleaseInputError("components must be an array");
  const out = new Set<ReleaseComponentName>();
  for (const c of v) {
    if (!(RELEASE_COMPONENTS as readonly unknown[]).includes(c)) {
      throw new ReleaseInputError(`unknown component ${JSON.stringify(c)}; known: ${RELEASE_COMPONENTS.join(", ")}`);
    }
    out.add(c as ReleaseComponentName);
  }
  return [...out];
}

export function parseVersions(v: unknown): ComponentVersion[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new ReleaseInputError("versions must be an array of {component, version}");
  const seen = new Map<ReleaseComponentName, string>();
  for (const item of v) {
    if (!isObj(item)) throw new ReleaseInputError("versions must be an array of {component, version}");
    const [component] = parseComponents([item.component]);
    if (typeof item.version !== "string" || !VERSION_RE.test(item.version)) {
      throw new ReleaseInputError(`version for ${component} must be a version string`);
    }
    if (seen.has(component)) throw new ReleaseInputError(`component ${component} listed twice`);
    seen.set(component, item.version);
  }
  return [...seen].map(([component, version]) => ({ component, version }));
}

export function parseTaskTags(v: unknown): TaskTag[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new ReleaseInputError("tasks must be an array of {task, components}");
  if (v.length > RELEASE_MAX_TASKS) throw new ReleaseInputError(`at most ${RELEASE_MAX_TASKS} tasks`);
  const merged = new Map<string, Set<ReleaseComponentName>>();
  for (const item of v) {
    const task = typeof item === "string" ? item : isObj(item) ? item.task : undefined;
    if (typeof task !== "string" || !TASK_SHORT_RE.test(task)) throw new ReleaseInputError("each task must be a TASK-N id");
    const key = task.toUpperCase();
    const set = merged.get(key) ?? new Set();
    for (const c of parseComponents(isObj(item) ? item.components : undefined)) set.add(c);
    merged.set(key, set);
  }
  return [...merged].map(([task, set]) => ({ task, components: [...set] }));
}

// ── read model ───────────────────────────────────────────────────────

export type ReleaseTaskLine = { shortId: string; title: string; status: string; components: string[] };
export type ReleaseView = {
  id: string; name: string; status: "PLANNED" | "RELEASED";
  targetAt: string | null; pickedAt: string | null; releasedAt: string | null;
  versions: Array<{ component: string; version: string }>;
  tasks: ReleaseTaskLine[];
  done: number; total: number;
};
export type ReleasesPage = { next: ReleaseView | null; planned: ReleaseView[]; history: ReleaseView[]; components: readonly string[] };

const DONE = new Set(["COMPLETED", "REVIEW", "NEEDS_USER"]);
const COMPONENT_ORDER = new Map(RELEASE_COMPONENTS.map((c, i) => [c, i]));
const byComponent = (a: { component: string }, b: { component: string }) =>
  (COMPONENT_ORDER.get(a.component as ReleaseComponentName) ?? 99) - (COMPONENT_ORDER.get(b.component as ReleaseComponentName) ?? 99);
const taskNum = (s: string) => Number(s.replace(/\D/g, "")) || 0;

const releaseInclude = {
  components: true,
  tasks: { include: { task: { select: { shortId: true, title: true, status: true } } } },
} satisfies Prisma.ReleaseInclude;
type ReleaseRow = Prisma.ReleaseGetPayload<{ include: typeof releaseInclude }>;

export function toView(r: ReleaseRow): ReleaseView {
  const tasks = r.tasks
    .filter((t) => t.task.status !== "DELETED")
    .map((t) => ({ shortId: t.task.shortId, title: t.task.title, status: t.task.status, components: [...t.components].sort() }))
    .sort((a, b) => Number(DONE.has(a.status)) - Number(DONE.has(b.status)) || taskNum(b.shortId) - taskNum(a.shortId));
  return {
    id: r.id, name: r.name, status: r.status,
    targetAt: r.targetAt?.toISOString() ?? null, pickedAt: r.pickedAt?.toISOString() ?? null, releasedAt: r.releasedAt?.toISOString() ?? null,
    versions: r.components.map(({ component, version }) => ({ component, version })).sort(byComponent),
    tasks, done: tasks.filter((t) => DONE.has(t.status)).length, total: tasks.length,
  };
}

/** Planned soonest-first (next = first; a picked one ships before the rest), then history newest-first. */
export function arrangeReleases(views: ReleaseView[]): Omit<ReleasesPage, "components"> {
  const t = (s: string | null) => (s ? Date.parse(s) : Number.POSITIVE_INFINITY);
  const planned = views.filter((v) => v.status === "PLANNED").sort((a, b) => Number(!a.pickedAt) - Number(!b.pickedAt) || t(a.targetAt) - t(b.targetAt) || a.name.localeCompare(b.name));
  const history = views.filter((v) => v.status === "RELEASED").sort((a, b) => t(b.releasedAt) - t(a.releasedAt));
  return { next: planned[0] ?? null, planned: planned.slice(1), history };
}

type Db = PrismaClient | Prisma.TransactionClient;

export async function listReleases(historyLimit = 30, db: PrismaClient = prisma): Promise<ReleasesPage> {
  const [planned, released] = await Promise.all([
    db.release.findMany({ where: { status: "PLANNED" }, include: releaseInclude }),
    db.release.findMany({ where: { status: "RELEASED" }, include: releaseInclude, orderBy: { releasedAt: "desc" }, take: Math.min(Math.max(historyLimit, 1), 200) }),
  ]);
  return { ...arrangeReleases([...planned, ...released].map(toView)), components: RELEASE_COMPONENTS };
}

async function getView(db: Db, id: string): Promise<ReleaseView> {
  const row = await db.release.findUnique({ where: { id }, include: releaseInclude });
  if (!row) throw new ReleaseInputError("release not found", 404);
  return toView(row);
}

async function findRelease(db: Db, ref: string) {
  const row = await db.release.findFirst({ where: { OR: [{ id: ref }, { name: ref }] } });
  if (row) return row;
  // TASK-5145: bots guess version names, so say which ones still take work.
  const open = await db.release.findMany({ where: { status: "PLANNED", pickedAt: null }, select: { name: true }, orderBy: { targetAt: "asc" } });
  const hint = open.length ? `open planned: ${open.map((r) => r.name).join(", ")}; release="next" tags the next one` : "no planned release is open";
  throw new ReleaseInputError(`release ${JSON.stringify(ref)} not found; ${hint}`, 404);
}

async function setVersions(db: Db, releaseId: string, versions: ComponentVersion[]) {
  for (const v of versions) {
    await db.releaseComponent.upsert({
      where: { releaseId_component: { releaseId, component: v.component } },
      create: { releaseId, ...v }, update: { version: v.version },
    });
  }
}

/** Tag cards; a card already tagged gains the new components. Returns the task ids touched. */
async function tag(db: Db, releaseId: string, tags: TaskTag[]): Promise<string[]> {
  if (tags.length === 0) return [];
  const rows = await db.agentTask.findMany({ where: { shortId: { in: tags.map((t) => t.task) } }, select: { id: true, shortId: true } });
  const idOf = new Map(rows.map((r) => [r.shortId.toUpperCase(), r.id]));
  const missing = tags.filter((t) => !idOf.has(t.task)).map((t) => t.task);
  if (missing.length) throw new ReleaseInputError(`unknown task ${missing.join(", ")}`, 404);
  for (const t of tags) {
    const taskId = idOf.get(t.task)!;
    const existing = await db.taskRelease.findUnique({ where: { taskId_releaseId: { taskId, releaseId } } });
    const components = [...new Set([...(existing?.components ?? []), ...t.components])];
    await db.taskRelease.upsert({
      where: { taskId_releaseId: { taskId, releaseId } },
      create: { taskId, releaseId, components }, update: { components },
    });
  }
  return [...idOf.values()];
}

export type CreateInput = { name: string; targetAt: Date | null; versions: ComponentVersion[]; tasks: TaskTag[] };

export async function createRelease(input: CreateInput, db: PrismaClient = prisma): Promise<ReleaseView> {
  return db.$transaction(async (tx) => {
    if (await tx.release.findUnique({ where: { name: input.name } })) throw new ReleaseInputError(`release ${input.name} already exists`, 409);
    const r = await tx.release.create({ data: { name: input.name, targetAt: input.targetAt } });
    await setVersions(tx, r.id, input.versions);
    await tag(tx, r.id, input.tasks);
    return getView(tx, r.id);
  });
}

export async function tagTasks(ref: string, tasks: TaskTag[], db: PrismaClient = prisma): Promise<ReleaseView> {
  return db.$transaction(async (tx) => {
    const r = await findRelease(tx, ref);
    await tag(tx, r.id, tasks);
    return getView(tx, r.id);
  });
}

export async function untagTask(ref: string, task: string, db: PrismaClient = prisma): Promise<ReleaseView> {
  if (!TASK_SHORT_RE.test(task)) throw new ReleaseInputError("task must be a TASK-N id");
  return db.$transaction(async (tx) => {
    const r = await findRelease(tx, ref);
    const t = await tx.agentTask.findUnique({ where: { shortId: task.toUpperCase() }, select: { id: true } });
    if (t) await tx.taskRelease.deleteMany({ where: { releaseId: r.id, taskId: t.id } });
    return getView(tx, r.id);
  });
}

export type UpdateInput = { name?: string; targetAt?: Date | null; versions: ComponentVersion[] };

export async function updateRelease(ref: string, input: UpdateInput, db: PrismaClient = prisma): Promise<ReleaseView> {
  return db.$transaction(async (tx) => {
    const r = await findRelease(tx, ref);
    if (input.name && input.name !== r.name && await tx.release.findUnique({ where: { name: input.name } })) {
      throw new ReleaseInputError(`release ${input.name} already exists`, 409);
    }
    await tx.release.update({ where: { id: r.id }, data: {
      ...(input.name ? { name: input.name } : {}),
      ...(input.targetAt !== undefined ? { targetAt: input.targetAt } : {}),
    } });
    await setVersions(tx, r.id, input.versions);
    return getView(tx, r.id);
  });
}

export type ShipInput = {
  releasedAt: Date; versions: ComponentVersion[]; tasks: TaskTag[];
  next: { name: string; targetAt: Date | null } | null;
};

/**
 * Mark a release shipped. Idempotent for a retried job: shipping an already
 * RELEASED release updates its versions/tags and keeps the first releasedAt.
 * Cards still not done stay tagged; the UI shows them as unfinished.
 */
export async function shipRelease(ref: string, input: ShipInput, db: PrismaClient = prisma): Promise<{ shipped: ReleaseView; next: ReleaseView | null }> {
  return db.$transaction(async (tx) => {
    const r = await findRelease(tx, ref);
    await tx.release.update({ where: { id: r.id }, data: { status: "RELEASED", releasedAt: r.releasedAt ?? input.releasedAt } });
    await setVersions(tx, r.id, input.versions);
    await tag(tx, r.id, input.tasks);
    let next: ReleaseView | null = null;
    if (input.next) {
      const existing = await tx.release.findUnique({ where: { name: input.next.name } });
      const n = existing ?? await tx.release.create({ data: { name: input.next.name, targetAt: input.next.targetAt } });
      next = await getView(tx, n.id);
    }
    return { shipped: await getView(tx, r.id), next };
  });
}

export type PickInput = {
  pickedAt: Date;
  /** Cards with commits in the picked code. */
  shipping: string[];
  /** Cards with commits that landed after it. */
  later: string[];
  next: { name: string; targetAt: Date | null };
};

/**
 * Record which cards a release's picked code carries. Those are tagged with it;
 * work that landed later, or is unfinished with nothing in the picked code,
 * moves to `next`. Safe to repeat when a fix joins the picked code, and after
 * shipping to correct the list (then unfinished cards stay, as history). If
 * `next` has shipped too, only cards on this list move; correct `next` after it.
 */
export async function pickRelease(ref: string, input: PickInput, db: PrismaClient = prisma): Promise<{ picked: ReleaseView; next: ReleaseView }> {
  return db.$transaction(async (tx) => {
    const r = await findRelease(tx, ref);
    if (input.next.name === r.name) throw new ReleaseInputError("next must be a different release");
    const next = await tx.release.findUnique({ where: { name: input.next.name } })
      ?? await tx.release.create({ data: { name: input.next.name, targetAt: input.next.targetAt } });
    if (next.status === "RELEASED" && r.status !== "RELEASED") throw new ReleaseInputError(`release ${next.name} has already shipped`, 409);
    await tx.release.update({ where: { id: r.id }, data: { pickedAt: input.pickedAt } });

    const shipping = new Set(input.shipping);
    const later = new Set(input.later.filter((t) => !shipping.has(t)));
    // Commit subjects can name cards that no longer exist, so look them up instead of trusting them.
    const cards = await tx.agentTask.findMany({
      where: { OR: [{ shortId: { in: [...shipping, ...later] } }, { releases: { some: { releaseId: r.id } } }] },
      select: { id: true, shortId: true, status: true, releases: { include: { release: { select: { status: true } } } } },
    });
    const move = async (card: (typeof cards)[number], from: typeof card.releases, to: string) => {
      const components = [...new Set(from.flatMap((t) => t.components))] as ReleaseComponentName[];
      await tag(tx, to, [{ task: card.shortId, components }]);
      await tx.taskRelease.deleteMany({ where: { taskId: card.id, releaseId: { in: from.map((t) => t.releaseId).filter((id) => id !== to) } } });
    };
    for (const card of cards) {
      const here = card.releases.filter((t) => t.releaseId === r.id);
      if (shipping.has(card.shortId)) {
        await move(card, card.releases.filter((t) => t.releaseId === r.id || t.release.status === "PLANNED"), r.id);
      } else if (here.length ? later.has(card.shortId) || (r.status === "PLANNED" && !DONE.has(card.status)) : !card.releases.length && next.status === "PLANNED") {
        await move(card, here, next.id);
      }
    }
    return { picked: await getView(tx, r.id), next: await getView(tx, next.id) };
  }, { timeout: 60_000 });
}

export async function deleteRelease(ref: string, db: PrismaClient = prisma): Promise<void> {
  const r = await findRelease(db, ref);
  if (r.status === "RELEASED") throw new ReleaseInputError("a shipped release is history and can't be deleted", 409);
  await db.release.delete({ where: { id: r.id } });
}

/** The releases one card is tagged with, newest first (for the card view). */
export async function releasesForTask(taskRef: string, db: PrismaClient = prisma) {
  const rows = await db.taskRelease.findMany({
    where: { task: TASK_SHORT_RE.test(taskRef) ? { shortId: taskRef.toUpperCase() } : { id: taskRef } },
    include: { release: true },
  });
  return rows
    .map((r) => ({ name: r.release.name, status: r.release.status, targetAt: r.release.targetAt?.toISOString() ?? null,
      pickedAt: r.release.pickedAt?.toISOString() ?? null,
      releasedAt: r.release.releasedAt?.toISOString() ?? null, components: r.components }))
    .sort((a, b) => Date.parse(b.releasedAt ?? b.targetAt ?? "9999") - Date.parse(a.releasedAt ?? a.targetAt ?? "9999"));
}
