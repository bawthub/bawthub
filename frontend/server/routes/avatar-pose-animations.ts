/**
 * TASK-3511: animations posed by hand in the avatar viewer's pose mode.
 *
 *   GET    /api/avatar/pose-animations        every saved animation, by name
 *   PUT    /api/avatar/pose-animations        {name, duration, loop, keys} save (a same-name save replaces it)
 *   DELETE /api/avatar/pose-animations/:id
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { boundUser } from "../lib/identity/requestUser";
import { parsePoseAnimation, type PoseKey } from "../../src/lib/avatarPoseAnimation";

export const avatarPoseAnimationRoutes = new Hono<AppEnv>();

function toJson(row: { id: string; name: string; duration: number; loop: boolean; keys: unknown; updatedAt: Date }) {
  return { id: row.id, name: row.name, duration: row.duration, loop: row.loop, keys: row.keys as PoseKey[], updatedAt: row.updatedAt.toISOString() };
}

avatarPoseAnimationRoutes.get("/api/avatar/pose-animations", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const rows = await prisma.avatarPoseAnimation.findMany({ orderBy: { name: "asc" }, take: 500 });
  return c.json({ animations: rows.map(toJson) });
});

avatarPoseAnimationRoutes.put("/api/avatar/pose-animations", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const anim = parsePoseAnimation(await c.req.json().catch(() => null));
  if (typeof anim === "string") return c.json({ error: anim }, 400);
  const data = { duration: anim.duration, loop: anim.loop, keys: anim.keys as unknown as object };
  const row = await prisma.avatarPoseAnimation.upsert({
    where: { name: anim.name },
    create: { name: anim.name, ...data },
    update: data,
  });
  return c.json({ animation: toJson(row) });
});

avatarPoseAnimationRoutes.delete("/api/avatar/pose-animations/:id", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const { count } = await prisma.avatarPoseAnimation.deleteMany({ where: { id: c.req.param("id") } });
  return count ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
});
