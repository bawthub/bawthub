/**
 * TASK-2694 release routes (lib/releases.ts has the model):
 *   GET    /api/tasks/releases                  {next, planned, history, components}
 *   POST   /api/tasks/releases                  {name, targetAt?, versions?, tasks?}  create PLANNED
 *   PATCH  /api/tasks/releases/:ref             {name?, targetAt?, versions?}
 *   DELETE /api/tasks/releases/:ref             planned releases only
 *   POST   /api/tasks/releases/:ref/tasks       {tasks: [{task, components}]}  tag cards
 *   DELETE /api/tasks/releases/:ref/tasks/:task untag one card
 *   POST   /api/tasks/releases/:ref/ship        {releasedAt?, versions, tasks?, next?: {name, targetAt?}}
 *   GET    /api/tasks/tasks/:task/releases      the releases one card is tagged with
 * :ref is the release id or name. The Releases page (UI slice) adds its
 * live-refresh event; this slice is the data and API only.
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import * as store from "../lib/releases";
import { ReleaseInputError, parseName, parseTaskTags, parseTime, parseVersions } from "../lib/releases";

type Store = Pick<typeof store, "listReleases" | "createRelease" | "updateRelease" | "deleteRelease" | "tagTasks" | "untagTask" | "shipRelease" | "releasesForTask">;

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

export function createReleaseRoutes(deps: Store = store) {
  const r = new Hono<AppEnv>();
  r.use("/api/tasks/releases/*", async (c, next) => { c.header("Cache-Control", "no-store"); await next(); });
  r.use("/api/tasks/releases", async (c, next) => { c.header("Cache-Control", "no-store"); await next(); });

  r.get("/api/tasks/releases", async (c) => {
    const limit = Number(c.req.query("history") ?? 30);
    try { return c.json(await deps.listReleases(Number.isFinite(limit) ? limit : 30)); } catch (e) { return fail(c, e); }
  });

  r.post("/api/tasks/releases", async (c) => {
    try {
      const b = await body(c);
      const view = await deps.createRelease({
        name: parseName(b.name), targetAt: parseTime(b.targetAt, "targetAt"),
        versions: parseVersions(b.versions), tasks: parseTaskTags(b.tasks),
      });
      return c.json(view, 201);
    } catch (e) { return fail(c, e); }
  });

  r.patch("/api/tasks/releases/:ref", async (c) => {
    try {
      const b = await body(c);
      return c.json(await deps.updateRelease(c.req.param("ref"), {
        name: b.name === undefined ? undefined : parseName(b.name),
        targetAt: b.targetAt === undefined ? undefined : parseTime(b.targetAt, "targetAt"),
        versions: parseVersions(b.versions),
      }));
    } catch (e) { return fail(c, e); }
  });

  r.delete("/api/tasks/releases/:ref", async (c) => {
    try { await deps.deleteRelease(c.req.param("ref")); return c.body(null, 204); } catch (e) { return fail(c, e); }
  });

  r.post("/api/tasks/releases/:ref/tasks", async (c) => {
    try {
      const b = await body(c);
      const tasks = parseTaskTags(b.tasks);
      if (tasks.length === 0) throw new ReleaseInputError("tasks must name at least one card");
      return c.json(await deps.tagTasks(c.req.param("ref"), tasks));
    } catch (e) { return fail(c, e); }
  });

  r.delete("/api/tasks/releases/:ref/tasks/:task", async (c) => {
    try { return c.json(await deps.untagTask(c.req.param("ref"), c.req.param("task"))); } catch (e) { return fail(c, e); }
  });

  r.post("/api/tasks/releases/:ref/ship", async (c) => {
    try {
      const b = await body(c);
      let next: store.ShipInput["next"] = null;
      if (b.next !== undefined && b.next !== null) {
        if (typeof b.next !== "object" || Array.isArray(b.next)) throw new ReleaseInputError("next must be {name, targetAt?}");
        const n = b.next as Record<string, unknown>;
        next = { name: parseName(n.name), targetAt: parseTime(n.targetAt, "next.targetAt") };
      }
      return c.json(await deps.shipRelease(c.req.param("ref"), {
        releasedAt: parseTime(b.releasedAt, "releasedAt") ?? new Date(),
        versions: parseVersions(b.versions), tasks: parseTaskTags(b.tasks), next,
      }));
    } catch (e) { return fail(c, e); }
  });

  r.get("/api/tasks/tasks/:task/releases", async (c) => {
    try { return c.json({ releases: await deps.releasesForTask(c.req.param("task")) }); } catch (e) { return fail(c, e); }
  });

  return r;
}

export const releaseRoutes = createReleaseRoutes();
