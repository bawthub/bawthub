/**
 * GET /internal/auth/admin-user?user=<entity id> → {admin} (TASK-5139): llm-bawt
 * asks whether the user a bot works for is an admin, before "Let bots change
 * admin settings" lets that bot skip the approval. Internal port only.
 *
 * With sign-in off everyone is an admin, as in the web app. While accounts are
 * being set up ("enroll") the account decides: a bot's turn has no person in
 * front of it, so someone without an admin account gets the approval card.
 */
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import { isAdminAccount } from "../lib/auth/adminAccount";
import type { AuthRuntime } from "../lib/auth/runtime";

export function createAdminUserRoutes(runtime: Pick<AuthRuntime, "deployment">, prisma: () => Pick<PrismaClient, "authUser">) {
  const routes = new Hono();
  routes.get("/internal/auth/admin-user", async (c) => {
    const user = c.req.query("user")?.trim();
    if (!user) return c.json({ error: "user is required" }, 400);
    const admin = !runtime.deployment.sessions || await isAdminAccount(prisma(), user);
    return c.json({ admin }, 200, { "Cache-Control": "no-store" });
  });
  return routes;
}
