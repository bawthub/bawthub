/**
 * TASK-2224: every llm-bawt media asset id this database references.
 *
 * llm-bawt's nightly media GC deletes assets nothing references. Task cards,
 * steps and reviews live here, so llm-bawt asks for this list and refuses to
 * delete anything unless it comes back complete. Columns are discovered from
 * information_schema (every text, JSON and text-array column) rather than
 * listed by hand, so a new place that stores an image link is covered without
 * a change here. Any failure answers 500 with complete=false.
 */

import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AppEnv } from "../lib/env";
import { sweepAssetIds, type MediaReferences } from "../lib/mediaReferences";
import { prisma } from "../lib/prisma";

const STATEMENT_TIMEOUT_MS = 120_000;
const SWEEP_BUDGET_MS = 540_000;

/** The nightly sweep, in a read-only transaction of its own. */
export async function collectReferencedAssetIds(
  db: PrismaClient = prisma,
  budgetMs: number = SWEEP_BUDGET_MS,
  now: () => number = Date.now,
): Promise<MediaReferences> {
  const deadline = now() + budgetMs;
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    return sweepAssetIds(tx, deadline, now);
  }, { timeout: budgetMs + 30_000, maxWait: 10_000 });
}

export function createInternalMediaReferenceRoutes(
  collect: () => Promise<MediaReferences> = () => collectReferencedAssetIds(),
) {
  const routes = new Hono<AppEnv>();
  routes.get("/internal/media/referenced-assets", async (c) => {
    try {
      return c.json(await collect());
    } catch (err) {
      const reason = err instanceof Error ? err.message.slice(0, 300) : "unknown";
      console.error("GET /internal/media/referenced-assets failed:", reason);
      return c.json({ complete: false, error: reason }, 500);
    }
  });
  return routes;
}

export const internalMediaReferenceRoutes = createInternalMediaReferenceRoutes();
