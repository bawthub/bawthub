/** The stored health checks: seeding, restoring defaults, provider rows, and the current list. */
import { prisma } from "../prisma";
import { isHousePreview } from "../isHousePreview";
import { monitorsWriterEnabled } from "../monitors";
import { OpsHealthClient } from "../opsHealth";
import { type HealthCheckConfig, type HealthCheckDefinition, PROVIDER_ID_RE, type HealthCheckKind } from "@/lib/systemHealth";
import { defaultHealthChecks, seedRows, INTRODUCED_DEFAULT_SLUGS, isIntroducedDefault } from "./defaults";
import { convertStoredHealthChecks } from "./conversions";
import { PROVIDER_CHECK_SLUG_PREFIX } from "./evaluate";
import { fetchProviderHealth, type ProviderReport } from "./probe";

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

/**
 * Delete the synced rows of providers that no longer exist (dropped from the
 * product, or an extra account the user removed), with their state and open
 * alert. Only a complete report can say so, and only the server that owns the
 * monitor state acts on it. A row someone made by hand under another slug stays.
 */
async function removeGoneProviderChecks(rows: ProviderRow[], { providers, complete }: ProviderReport): Promise<void> {
  if (!complete || !monitorsWriterEnabled()) return;
  const gone = rows.filter((row) => row.slug === `${PROVIDER_CHECK_SLUG_PREFIX}${row.target}` && !providers.has(row.target));
  if (!gone.length) return;
  const slugs = gone.map((row) => row.slug);
  await prisma.$transaction([
    prisma.healthCheck.deleteMany({ where: { id: { in: gone.map((row) => row.id) } } }),
    prisma.monitorState.deleteMany({ where: { slug: { in: slugs } } }),
    prisma.monitorEpisode.updateMany({ where: { openSlug: { in: slugs } }, data: { openSlug: null, closedAt: new Date() } }),
  ]);
  console.info(`[systemHealth] removed checks for providers that no longer exist: ${slugs.join(", ")}`);
}

type ProviderRow = Pick<Row, "id" | "slug" | "target">;
let lastSync: Promise<unknown> = Promise.resolve();

/**
 * Match the provider rows to what llm-bawt reports: drop those of gone
 * providers, add one for each configured provider that has none. One at a
 * time, so an older report is never applied after a newer one.
 */
export function syncProviderChecks(): Promise<number> {
  const sync = lastSync.then(syncOnce, syncOnce);
  lastSync = sync;
  return sync;
}

async function syncOnce(): Promise<number> {
  if (isHousePreview()) return 0;
  // Seed the defaults first: seeding only runs on an empty table, so provider
  // rows landing first on a fresh install would suppress it for good.
  await ensureHealthChecksSeeded();
  // Read before the report: a row another server adds meanwhile may be for a
  // provider that is newer than the report, so it is no candidate for removal.
  const rows = await prisma.healthCheck.findMany({ where: { kind: "provider" }, select: { id: true, slug: true, target: true } });
  const report = await fetchProviderHealth();
  await removeGoneProviderChecks(rows, report);
  const configured = [...report.providers.values()].filter((p) => p.state !== "unconfigured" && PROVIDER_ID_RE.test(p.id));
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
