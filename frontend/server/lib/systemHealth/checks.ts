/** The stored health checks: seeding, restoring defaults, provider rows, and the current list. */
import { prisma } from "../prisma";
import { isHousePreview } from "../isHousePreview";
import { OpsHealthClient } from "../opsHealth";
import { type HealthCheckConfig, type HealthCheckDefinition, PROVIDER_ID_RE, type HealthCheckKind, type ProviderCheckDetail } from "@/lib/systemHealth";
import { defaultHealthChecks, seedRows, INTRODUCED_DEFAULT_SLUGS, isIntroducedDefault } from "./defaults";
import { convertStoredHealthChecks } from "./conversions";
import { PROVIDER_CHECK_SLUG_PREFIX } from "./evaluate";

/** Seed defaults when the table is empty (first use); add missing introduced defaults. */
export async function ensureHealthChecksSeeded(): Promise<void> {
  if (isHousePreview()) return;
  if ((await prisma.healthCheck.count()) === 0) {
    await prisma.healthCheck.createMany({ data: seedRows(defaultHealthChecks()), skipDuplicates: true });
    return;
  }
  await addIntroducedDefaults();
}

export async function addIntroducedDefaults(): Promise<number> {
  const present = new Set((await prisma.healthCheck.findMany({
    where: { slug: { in: [...INTRODUCED_DEFAULT_SLUGS] } }, select: { slug: true },
  })).map((row) => row.slug));
  const missing = defaultHealthChecks().filter((s) => isIntroducedDefault(s.slug) && !present.has(s.slug));
  if (!missing.length) return 0;
  const max = await prisma.healthCheck.aggregate({ _max: { position: true } });
  const base = (max._max.position ?? -1) + 1;
  const { count } = await prisma.healthCheck.createMany({
    data: seedRows(missing).map((row) => ({ ...row, position: base + row.position })),
    skipDuplicates: true,
  });
  return count;
}

/** Re-create any missing default rows; never touches existing or custom rows. */
export async function restoreDefaultHealthChecks(): Promise<number> {
  const max = await prisma.healthCheck.aggregate({ _max: { position: true } });
  const base = (max._max.position ?? -1) + 1;
  const rows = seedRows(defaultHealthChecks()).map((row) => ({ ...row, position: base + row.position }));
  const result = await prisma.healthCheck.createMany({ data: rows, skipDuplicates: true });
  return result.count;
}

export type Row = Awaited<ReturnType<typeof prisma.healthCheck.findMany>>[number];

export function toDefinition(row: Row): HealthCheckDefinition {
  const config = row.config && typeof row.config === "object" && !Array.isArray(row.config)
    ? (row.config as HealthCheckConfig) : {};
  return {
    id: row.id, slug: row.slug, name: row.name, group: row.group,
    kind: row.kind as HealthCheckKind, target: row.target, config,
    enabled: row.enabled, critical: row.critical, position: row.position,
  };
}

export async function listHealthChecks(ops: OpsHealthClient = new OpsHealthClient()): Promise<HealthCheckDefinition[]> {
  await ensureHealthChecksSeeded();
  await convertStoredHealthChecks(ops);
  const rows = await prisma.healthCheck.findMany({ orderBy: [{ position: "asc" }, { name: "asc" }] });
  return rows.map(toDefinition);
}

/** Add a row for each configured provider that has none; never touches existing rows. */
export async function syncProviderChecks(providers: Map<string, ProviderCheckDetail>): Promise<number> {
  if (isHousePreview()) return 0;
  // Seed the defaults first: seeding only runs on an empty table, so provider
  // rows landing first on a fresh install would suppress it for good.
  await ensureHealthChecksSeeded();
  const configured = [...providers.values()].filter((p) => p.state !== "unconfigured" && PROVIDER_ID_RE.test(p.id));
  if (!configured.length) return 0;
  const { count } = await prisma.healthCheck.createMany({
    data: configured.map((p) => ({
      slug: `${PROVIDER_CHECK_SLUG_PREFIX}${p.id}`, name: p.label, group: "Providers",
      kind: "provider", target: p.id, config: {}, enabled: true, critical: true, position: 1000,
    })),
    skipDuplicates: true,
  });
  return count;
}
