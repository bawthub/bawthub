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
import { prisma } from "../lib/prisma";

const ASSET_ID = "ma_[0-9A-Z]{26}";
const STATEMENT_TIMEOUT_MS = 120_000;
const SWEEP_BUDGET_MS = 540_000;

const FIND_TEXT_COLUMNS = `
  SELECT c.table_name, c.column_name
  FROM information_schema.columns c
  JOIN information_schema.tables t
    ON t.table_schema = c.table_schema AND t.table_name = c.table_name
  WHERE c.table_schema = current_schema()
    AND t.table_type = 'BASE TABLE'
    AND (
      c.data_type IN ('text', 'character varying', 'character', 'json', 'jsonb')
      OR (c.data_type = 'ARRAY' AND c.udt_name IN ('_text', '_varchar', '_bpchar', '_json', '_jsonb'))
    )
  ORDER BY c.table_name, c.column_name`;

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

export function columnIdsSql(table: string, column: string): string {
  const t = quoteIdent(table);
  const c = quoteIdent(column);
  return `SELECT DISTINCT m[1] AS asset_id FROM ${t} x, LATERAL regexp_matches(x.${c}::text, '(${ASSET_ID})', 'g') AS m WHERE strpos(x.${c}::text, 'ma_') > 0`;
}

export type MediaReferences = { complete: true; columns_scanned: number; ids: string[] };

/** Sweep every text-bearing column; throws if any part can't be read. */
export async function collectReferencedAssetIds(
  db: PrismaClient = prisma,
  budgetMs: number = SWEEP_BUDGET_MS,
  now: () => number = Date.now,
): Promise<MediaReferences> {
  const deadline = now() + budgetMs;
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    const columns = await tx.$queryRawUnsafe<{ table_name: string; column_name: string }[]>(FIND_TEXT_COLUMNS);
    if (columns.length === 0) throw new Error("no text columns discovered");
    const ids = new Set<string>();
    for (const { table_name, column_name } of columns) {
      if (now() > deadline) throw new Error(`sweep budget exceeded before ${table_name}.${column_name}`);
      const rows = await tx.$queryRawUnsafe<{ asset_id: string | null }[]>(columnIdsSql(table_name, column_name));
      for (const row of rows) if (row.asset_id) ids.add(row.asset_id);
    }
    // The last column can finish past the deadline; that pass is not complete.
    if (now() > deadline) throw new Error("sweep budget exceeded after the last column");
    return { complete: true as const, columns_scanned: columns.length, ids: [...ids].sort() };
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
