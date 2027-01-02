/**
 * Every llm-bawt media asset id this database shows (TASK-2224), for the
 * nightly media cleanup (routes/internal-media-references.ts) and for deciding
 * which files stay when a person is deleted (auth/accountDeletion.ts).
 */

import type { Prisma } from "@prisma/client";

const ASSET_ID = "ma_[0-9A-Z]{26}";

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

/** Every asset id the transaction can see; throws if any column can't be read before the deadline. */
export async function sweepAssetIds(
  tx: Pick<Prisma.TransactionClient, "$queryRawUnsafe">,
  deadline: number,
  now: () => number = Date.now,
): Promise<MediaReferences> {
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
  return { complete: true, columns_scanned: columns.length, ids: [...ids].sort() };
}
