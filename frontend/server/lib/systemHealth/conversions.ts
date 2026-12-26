/** One-time changes to health-check rows a past release stored: retired defaults, Docker names to services, tenant adoption. */
import type { Prisma } from "@prisma/client";
import { applyOnce, type DataChange } from "../dataChanges/applyOnce";
import { activityRow } from "../agentActivity";
import { OpsHealthClient, type OpsServiceInstance } from "../opsHealth";
import { type Seed, docker, SERVICE_SEEDS, serviceSeed, DEFAULT_HEALTH_CHECKS, tenantDefaultHealthChecks, tenantProject } from "./defaults";
import type { Row } from "./checks";

/** The exact-container-name defaults a past release seeded, keyed by slug (TASK-1157). */
export const LEGACY_DOCKER_DEFAULT_HEALTH_CHECKS: Seed[] = SERVICE_SEEDS.map(
  ([slug, name, group, , container, critical = true]) => docker(slug, name, group, container, critical));

/**
 * Defaults a past release seeded for a service the product no longer ships.
 * Every install that seeded one would alarm on it forever, so it is
 * deleted once, but only while it is still the untouched shipped default: an
 * edited row (any field, or `updatedAt` past `createdAt`) is the operator's
 * and stays. The OpenClaw bridge was removed in TASK-1439;
 * the native Codex bridge in TASK-2117 (TASK-2125), shipped in both the
 * service form and the earlier exact-container form, so a slug may list more
 * than one shipped shape. Prune a default retired after this shipped under a
 * new change name.
 */
export const RETIRED_DEFAULT_HEALTH_CHECKS: Seed[] = [
  docker("bridge.openclaw", "OpenClaw bridge", "Agent bridges", "llm-bawt-openclaw-bridge"),
  { slug: "bridge.codex", name: "Codex bridge", group: "Agent bridges", kind: "service",
    target: "llm-bawt.codex-bridge", critical: true },
  docker("bridge.codex", "Codex bridge", "Agent bridges", "llm-bawt-codex-bridge"),
];

function isUntouchedSeed(row: Row, seed: Seed): boolean {
  const config = row.config && typeof row.config === "object" && !Array.isArray(row.config) ? row.config : null;
  return row.name === seed.name && row.group === seed.group && row.kind === seed.kind
    && row.target === seed.target && row.critical === seed.critical && row.enabled
    && config !== null && sameConfig(config as Record<string, unknown>, seed.config ?? {})
    && row.updatedAt.getTime() === row.createdAt.getTime();
}

function sameConfig(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === (b as Record<string, unknown>)[key]);
}

/**
 * TASK-2141: a tenant seeded before its own defaults existed holds the host
 * set. Each row still untouched as shipped becomes the tenant's default for
 * that slug (kept untouched), or is deleted when the tenant has none; an
 * edited row is the operator's and stays. Keyed on the read's `updatedAt`.
 */
export async function adoptTenantDefaultHealthChecks(db: Prisma.TransactionClient, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const project = tenantProject(env);
  if (!project) return 0;
  const own = new Map(tenantDefaultHealthChecks(project).map((seed) => [seed.slug, seed]));
  const host = new Map(DEFAULT_HEALTH_CHECKS.map((seed) => [seed.slug, seed]));
  const rows = await db.healthCheck.findMany({ where: { slug: { in: [...host.keys()] } } });
  let changed = 0;
  for (const row of rows) {
    const shipped = host.get(row.slug)!;
    const tenant = own.get(row.slug);
    if (tenant === shipped || !isUntouchedSeed(row, shipped)) continue;
    const where = { id: row.id, updatedAt: row.updatedAt };
    changed += tenant
      ? (await db.healthCheck.updateMany({ where, data: {
        name: tenant.name, target: tenant.target, config: tenant.config ?? {}, updatedAt: row.createdAt,
      } })).count
      : (await db.healthCheck.deleteMany({ where })).count;
  }
  return changed;
}

/** Delete retired defaults that are still untouched; returns how many. Idempotent. */
export async function pruneRetiredDefaultHealthChecks(db: Prisma.TransactionClient): Promise<number> {
  const slugs = [...new Set(RETIRED_DEFAULT_HEALTH_CHECKS.map((seed) => seed.slug))];
  const rows = await db.healthCheck.findMany({ where: { slug: { in: slugs } } });
  let pruned = 0;
  for (const row of rows) {
    if (!RETIRED_DEFAULT_HEALTH_CHECKS.some((seed) => seed.slug === row.slug && isUntouchedSeed(row, seed))) continue;
    // Keyed on the read's updatedAt: an edit that lands in between keeps the row.
    const { count } = await db.healthCheck.deleteMany({ where: { id: row.id, updatedAt: row.updatedAt } });
    pruned += count;
  }
  return pruned;
}

type Upgrade = { converted: number; complete: boolean };

/**
 * TASK-1169 S2b: move `kind=docker` rows onto Compose service ids:
 *  - an untouched legacy default becomes its service default and stays
 *    untouched (`updatedAt` kept at `createdAt`);
 *  - an operator's docker row converts only when a fresh inventory has exactly
 *    one service with an instance named its target; every other field is kept
 *    and an activity row records it;
 *  - anything else stays `kind=docker` (shown as a legacy container target).
 * Unavailable or stale observations write nothing to operator rows and leave
 * the pass incomplete so a later call retries. Writes are keyed on the read's
 * `updatedAt`, so a concurrent edit wins. A failed audit row rolls the whole
 * change back, to run again later.
 */
export async function upgradeLegacyDockerHealthChecks(db: Prisma.TransactionClient, ops: OpsHealthClient): Promise<Upgrade> {
  const legacy = new Map(LEGACY_DOCKER_DEFAULT_HEALTH_CHECKS.map((seed) => [seed.slug, seed]));
  const rows = await db.healthCheck.findMany({ where: { kind: "docker" } });
  let converted = 0;
  const edited: Row[] = [];
  for (const row of rows) {
    const shipped = legacy.get(row.slug);
    if (shipped && isUntouchedSeed(row, shipped)) {
      const { count } = await db.healthCheck.updateMany({
        where: { id: row.id, updatedAt: row.updatedAt, kind: "docker", target: row.target },
        data: { kind: "service", target: serviceSeed.get(row.slug)!.target, updatedAt: row.createdAt },
      });
      converted += count;
    } else {
      edited.push(row);
    }
  }
  if (!edited.length) return { converted, complete: true };
  let services: ReadonlyMap<string, OpsServiceInstance[]>;
  try {
    services = await ops.services();
  } catch {
    return { converted, complete: false };
  }
  for (const row of edited) {
    const matches = [...services].filter(([, instances]) => instances.some((i) => i.name === row.target));
    if (matches.length !== 1) continue;
    const [serviceId] = matches[0];
    const { count } = await db.healthCheck.updateMany({
      where: { id: row.id, updatedAt: row.updatedAt, kind: "docker", target: row.target },
      data: { kind: "service", target: serviceId },
    });
    if (count) await db.agentActivity.create({ data: activityRow({
      type: "health_check.converted", actorType: "system", actorId: "system-health",
      meta: { healthCheckId: row.id, slug: row.slug, fromKind: "docker", fromTarget: row.target, toKind: "service", toTarget: serviceId },
    }) });
    converted += count;
  }
  return { converted, complete: true };
}

/**
 * Every health-check change, in order: adoption comes last because the Docker
 * upgrade first moves a tenant's rows onto the host ids it recognises. One
 * that fails is logged and tried again on the next call; the rest still run.
 */
export async function convertStoredHealthChecks(ops: OpsHealthClient): Promise<void> {
  const changes = [
    ["health-checks-retired-defaults", (tx) => pruneRetiredDefaultHealthChecks(tx).then(() => true)],
    ["health-checks-docker-to-service", (tx) => upgradeLegacyDockerHealthChecks(tx, ops).then(({ complete }) => complete)],
    ["health-checks-tenant-defaults", (tx) => adoptTenantDefaultHealthChecks(tx).then(() => true)],
  ] satisfies [string, DataChange][];
  for (const [name, change] of changes) {
    await applyOnce(name, change).catch((error: unknown) => console.warn(`[systemHealth] ${name} failed:`, error));
  }
}
