/**
 * TASK-2694 release routes (lib/releases.ts has the model):
 *   GET    /api/tasks/releases                  {next, planned, history, components}
 *   POST   /api/tasks/releases                  {name, targetAt?, versions?, tasks?}  create PLANNED
 *   PATCH  /api/tasks/releases/:ref             {name?, targetAt?, versions?}
 *   DELETE /api/tasks/releases/:ref             planned releases only
 *   POST   /api/tasks/releases/:ref/tasks       {tasks: [{task, components}]}  tag cards
 *   DELETE /api/tasks/releases/:ref/tasks/:task untag one card
 *   POST   /api/tasks/releases/:ref/ship        {releasedAt?, versions, tasks?, next?: {name, targetAt?}}
 *   POST   /api/tasks/releases/:ref/pick        {shipping: [TASK-N], later: [TASK-N], pickedAt?, next?: {name, targetAt?}}  its code is picked
 *   GET    /api/tasks/releases/settings         {recordUpdates}
 *   PUT    /api/tasks/releases/settings         {recordUpdates}  record each BawtHub version here when it starts (off by default)
 *   GET    /api/tasks/tasks/:task/releases      the releases one card is tagged with
 * :ref is the release id or name. Writes publish task_changed so open
 * Releases pages (/tasks/releases) refetch.
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import * as releases from "../lib/releases";
import type * as store from "../lib/releases";
import { nextReleaseName, readRecordUpdates, releaseName, writeRecordUpdates } from "../lib/releaseBoot";
import { publishTaskChanged } from "../lib/taskWrites/publish";
import { ReleaseInputError, parseName, parseTaskTags, parseTime, parseVersions } from "../lib/releases";

type Store = Pick<typeof store, "listReleases" | "createRelease" | "updateRelease" | "deleteRelease" | "tagTasks" | "untagTask" | "shipRelease" | "pickRelease" | "releasesForTask"> & { readRecordUpdates: () => Promise<boolean>; writeRecordUpdates: (on: boolean) => Promise<void> };

async function body(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  const b: unknown = await c.req.json().catch(() => null);
  if (b === null || typeof b !== "object" || Array.isArray(b)) throw new ReleaseInputError("body must be a JSON object");
  return b as Record<string, unknown>;
}

function fail(c: Context<AppEnv>, e: unknown) {
  if (e instanceof ReleaseInputError) return c.json({ error: e.message }, e.status);
  console.error("Release route failed:", e instanceof Error ? e.message : "Unknown error");
  return c.json({ error: "Releases temporarily unavailable." }, 503);
}

/** task_changed ids must match ^[A-Za-z0-9_-]{1,64}$ or llm-bawt rejects the whole event. */
export function releaseEventId(ref: string): string {
  return `release-${ref}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 64);
}

/** Open Releases pages refetch on task_changed; name the release's cards (or the release itself when it has none). */
function announce(...views: Array<store.ReleaseView | null | undefined>): void {
  const ids = new Set<string>();
  for (const v of views) if (v) { ids.add(releaseEventId(v.id)); for (const t of v.tasks ?? []) ids.add(t.shortId); }
  void publishTaskChanged(ids);
}

function parseNext(v: unknown): store.PickInput["next"] | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) throw new ReleaseInputError("next must be {name, targetAt?}");
  const n = v as Record<string, unknown>;
  return { name: parseName(n.name), targetAt: parseTime(n.targetAt, "next.targetAt") };
}

export function createReleaseRoutes(deps: Store = { ...releases, readRecordUpdates: () => readRecordUpdates(), writeRecordUpdates: (on) => writeRecordUpdates(on) }, notify: typeof announce = announce) {
  const r = new Hono<AppEnv>();
  r.use("/api/tasks/releases/*", async (c, next) => { c.header("Cache-Control", "no-store"); await next(); });
  r.use("/api/tasks/releases", async (c, next) => { c.header("Cache-Control", "no-store"); await next(); });

  r.get("/api/tasks/releases", async (c) => {
    const limit = Number(c.req.query("history") ?? 30);
    try { return c.json(await deps.listReleases(Number.isFinite(limit) ? limit : 30)); } catch (e) { return fail(c, e); }
  });

  r.get("/api/tasks/releases/settings", async (c) => {
    try { return c.json({ recordUpdates: await deps.readRecordUpdates() }); } catch (e) { return fail(c, e); }
  });

  r.put("/api/tasks/releases/settings", async (c) => {
    try {
      const { recordUpdates } = await body(c);
      if (typeof recordUpdates !== "boolean") throw new ReleaseInputError("recordUpdates must be true or false");
      await deps.writeRecordUpdates(recordUpdates);
      return c.json({ recordUpdates });
    } catch (e) { return fail(c, e); }
  });

  r.post("/api/tasks/releases", async (c) => {
    try {
      const b = await body(c);
      const view = await deps.createRelease({
        name: parseName(b.name), targetAt: parseTime(b.targetAt, "targetAt"),
        versions: parseVersions(b.versions), tasks: parseTaskTags(b.tasks),
      });
      notify(view);
      return c.json(view, 201);
    } catch (e) { return fail(c, e); }
  });

  r.patch("/api/tasks/releases/:ref", async (c) => {
    try {
      const b = await body(c);
      const view = await deps.updateRelease(c.req.param("ref"), {
        name: b.name === undefined ? undefined : parseName(b.name),
        targetAt: b.targetAt === undefined ? undefined : parseTime(b.targetAt, "targetAt"),
        versions: parseVersions(b.versions),
      });
      notify(view);
      return c.json(view);
    } catch (e) { return fail(c, e); }
  });

  r.delete("/api/tasks/releases/:ref", async (c) => {
    try { await deps.deleteRelease(c.req.param("ref")); void publishTaskChanged(new Set([releaseEventId(c.req.param("ref"))])); return c.body(null, 204); } catch (e) { return fail(c, e); }
  });

  r.post("/api/tasks/releases/:ref/tasks", async (c) => {
    try {
      const b = await body(c);
      const tasks = parseTaskTags(b.tasks);
      if (tasks.length === 0) throw new ReleaseInputError("tasks must name at least one card");
      const view = await deps.tagTasks(c.req.param("ref"), tasks);
      notify(view);
      return c.json(view);
    } catch (e) { return fail(c, e); }
  });

  r.delete("/api/tasks/releases/:ref/tasks/:task", async (c) => {
    try { const view = await deps.untagTask(c.req.param("ref"), c.req.param("task")); notify(view); return c.json(view); } catch (e) { return fail(c, e); }
  });

  r.post("/api/tasks/releases/:ref/ship", async (c) => {
    try {
      const b = await body(c);
      const out = await deps.shipRelease(c.req.param("ref"), {
        releasedAt: parseTime(b.releasedAt, "releasedAt") ?? new Date(),
        versions: parseVersions(b.versions), tasks: parseTaskTags(b.tasks), next: parseNext(b.next),
      });
      notify(out.shipped, out.next);
      return c.json(out);
    } catch (e) { return fail(c, e); }
  });

  r.post("/api/tasks/releases/:ref/pick", async (c) => {
    try {
      const b = await body(c);
      const ref = parseName(c.req.param("ref"));
      if (!Array.isArray(b.shipping) || !Array.isArray(b.later)) throw new ReleaseInputError("shipping and later must be arrays of TASK-N ids");
      const cards = (v: unknown) => parseTaskTags(v).map((t) => t.task);
      const version = releaseName(ref);
      const next = parseNext(b.next) ?? (version ? { name: nextReleaseName(version), targetAt: null } : null);
      if (!next) throw new ReleaseInputError("next is required when the release isn't named like v0.1.139");
      const out = await deps.pickRelease(ref, {
        pickedAt: parseTime(b.pickedAt, "pickedAt") ?? new Date(), shipping: cards(b.shipping), later: cards(b.later), next,
      });
      notify(out.picked, out.next);
      return c.json(out);
    } catch (e) { return fail(c, e); }
  });

  r.get("/api/tasks/tasks/:task/releases", async (c) => {
    try { return c.json({ releases: await deps.releasesForTask(c.req.param("task")) }); } catch (e) { return fail(c, e); }
  });

  return r;
}

export const releaseRoutes = createReleaseRoutes();
