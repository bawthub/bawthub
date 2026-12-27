/**
 * System health (TASK-1157).
 *
 * GET    /api/system/health                         — one-call aggregate verdict
 * GET    /api/system/health/checks                  — configured checks
 * POST   /api/system/health/checks                  — add a check
 * PATCH  /api/system/health/checks/:id              — edit / toggle a check
 * DELETE /api/system/health/checks/:id              — remove a check
 * POST   /api/system/health/checks/restore-defaults — re-add missing defaults
 * GET    /api/system/health/services                — observed Compose service ids (form suggestions)
 * POST   /api/system/health/checks/:id/heartbeat-token — new heartbeat ping token, shown once (TASK-1712)
 */

import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import { OpsHealthClient } from "../lib/opsHealth";
import { prisma } from "../lib/prisma";
import {
  isIntroducedDefault,
  listHealthChecks,
  restoreDefaultHealthChecks,
  getSystemHealth,
  healthForNonAdmin,
  invalidateSystemHealthCache,
  toDefinition,
} from "../lib/systemHealth";
import { validateHealthCheckInput, validateTarget, type HealthCheckKind } from "@/lib/systemHealth";
import { publicErrorText } from "../lib/publicError";
import { requestUserIsAdmin } from "../lib/identity/requestUser";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";
import { rotateHeartbeatToken } from "../lib/monitorHeartbeat";

export const systemHealthRoutes = new Hono<AppEnv>();

function prismaCode(error: unknown): string | null {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

function failure(c: Context<AppEnv>, error: unknown, route: string) {
  const code = prismaCode(error);
  if (code === "P2025") return c.json({ error: "health check not found" }, 404);
  if (code === "P2002") return c.json({ error: "slug already exists" }, 409);
  console.error(`[system-health] ${route} failed:`, error);
  return c.json({ error: publicErrorText(error, `system-health ${route}`, "internal error") }, 500);
}

/** Admins, bots and jobs read everything; anyone else is a signed-in non-admin. */
const seesEverything = (c: Context<AppEnv>) => !!verifiedServiceCaller(c) || requestUserIsAdmin(c);

async function readJson(c: Context<AppEnv>): Promise<unknown> {
  try { return await c.req.json(); } catch { return null; }
}

// A check edit must not be hidden behind the shared result cache (TASK-2104).
systemHealthRoutes.use("/api/system/health/checks/*", async (c, next) => {
  await next();
  if (c.req.method !== "GET") invalidateSystemHealthCache();
});

systemHealthRoutes.get("/api/system/health", async (c) => {
  try {
    const { payload, cached } = await getSystemHealth({ fresh: c.req.query("fresh") === "1", probe: c.req.query("probe") || undefined });
    // Visible in the network panel: a shared run vs. one this request started.
    c.header("X-System-Health", cached ? "shared" : "run");
    return c.json(seesEverything(c) ? payload : await healthForNonAdmin(payload));
  } catch (error) {
    return failure(c, error, "aggregate");
  }
});

// Every check's address, credential name and who it wakes: only the admin's Configure sheet and bots use it.
systemHealthRoutes.get("/api/system/health/checks", async (c) => {
  if (!seesEverything(c)) return c.json({ error: "Only an admin can do this", code: "admin_required", detail: "Only an admin can do this" }, 403);
  try {
    return c.json({ checks: await listHealthChecks() });
  } catch (error) {
    return failure(c, error, "list");
  }
});

// Suggestions only: an unavailable or stale inventory is 503, never an empty list.
systemHealthRoutes.get("/api/system/health/services", async (c) => {
  try {
    const services = await new OpsHealthClient().services();
    return c.json({ services: [...services.keys()].sort() });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "ops health unavailable" }, 503);
  }
});

systemHealthRoutes.post("/api/system/health/checks/restore-defaults", async (c) => {
  try {
    const restored = await restoreDefaultHealthChecks();
    return c.json({ restored, checks: await listHealthChecks() });
  } catch (error) {
    return failure(c, error, "restore-defaults");
  }
});

systemHealthRoutes.post("/api/system/health/checks", async (c) => {
  const parsed = validateHealthCheckInput(await readJson(c), false);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const value = parsed.value as Required<Pick<typeof parsed.value, "slug" | "name" | "kind" | "target">> & typeof parsed.value;
  const targetError = validateTarget(value.kind, value.target);
  if (targetError) return c.json({ error: targetError }, 400);
  try {
    const max = await prisma.healthCheck.aggregate({ _max: { position: true } });
    const row = await prisma.healthCheck.create({
      data: { ...value, config: value.config ?? {}, position: value.position ?? (max._max.position ?? -1) + 1 },
    });
    return c.json({ check: toDefinition(row) }, 201);
  } catch (error) {
    return failure(c, error, "create");
  }
});

systemHealthRoutes.patch("/api/system/health/checks/:id", async (c) => {
  const parsed = validateHealthCheckInput(await readJson(c), true);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  const id = c.req.param("id");
  try {
    if (parsed.value.kind !== undefined || parsed.value.target !== undefined) {
      const current = await prisma.healthCheck.findUniqueOrThrow({ where: { id } });
      const targetError = validateTarget(
        (parsed.value.kind ?? current.kind) as HealthCheckKind,
        parsed.value.target ?? current.target,
      );
      if (targetError) return c.json({ error: targetError }, 400);
    }
    const { config, ...rest } = parsed.value;
    const row = await prisma.healthCheck.update({
      where: { id },
      data: { ...rest, ...(config !== undefined ? { config } : {}) },
    });
    return c.json({ check: toDefinition(row) });
  } catch (error) {
    return failure(c, error, "update");
  }
});

// TASK-1712: a new heartbeat ping token, shown once. The old one stops working.
systemHealthRoutes.post("/api/system/health/checks/:id/heartbeat-token", async (c) => {
  try {
    const id = c.req.param("id");
    const token = await rotateHeartbeatToken(id);
    if (!token) return c.json({ error: "not a heartbeat check" }, 404);
    return c.json({ token, pingPath: `/api/hooks/monitors/${id}/ping` });
  } catch (error) {
    return failure(c, error, "heartbeat-token");
  }
});

systemHealthRoutes.delete("/api/system/health/checks/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const row = await prisma.healthCheck.findUnique({ where: { id }, select: { slug: true, kind: true } });
    // TASK-1704: an introduced default is re-added while absent, so "delete"
    // keeps it as a disabled row and the operator's removal sticks.
    // TASK-2104: a provider row is re-synced while absent, so it is kept disabled too.
    if (row && (isIntroducedDefault(row.slug) || row.kind === "provider")) {
      await prisma.healthCheck.update({ where: { id }, data: { enabled: false } });
      return c.json({ deleted: false, disabled: true });
    }
    await prisma.healthCheck.delete({ where: { id } });
    return c.json({ deleted: true });
  } catch (error) {
    return failure(c, error, "delete");
  }
});
