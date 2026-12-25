/**
 * Consolidated system health (TASK-1157).
 *
 * One call — GET /api/system/health — runs every enabled HealthCheck row in
 * parallel and returns a single verdict. Lives in the Hono server on purpose:
 * it shares fate with the dashboard, so the Python voice backend or llm-bawt
 * dying shows up as a red row instead of a dead page. Service observations come
 * from the independent ops health API, never a socket mounted into Hono.
 *
 * The check set is DB-backed (HealthCheck); DEFAULT_HEALTH_CHECKS only seeds
 * an empty table and backs "restore defaults".
 */

import { prisma } from "./prisma";
import { isHousePreview } from "./isHousePreview";
import { activityRow } from "./agentActivity";
import { OpsHealthClient, type OpsContainerState, type OpsServiceDetails, type OpsServiceInstance } from "./opsHealth";
import { resolveLlmUrl } from "./llmUrl";
import { publishHealthChanged, publishServicesChanged } from "./taskWrites/publish";
import { opsServicesView } from "./opsServiceProjects";
import { observeHeartbeat } from "./monitorHeartbeat";
import { observeAlert } from "./monitorAlert";
import { forgetMonitorCredential, historyPath, monitorCredential, newestHistoryChange } from "./monitorCredentials";
import { sweepFeedbackNotices } from "./feedbackNotice";
import { sendMonitorWakes } from "./monitorWakes";
import { openEpisodes, monitorSince, monitorsRecentlyWritten, monitorsWriterEnabled, noteProbed, probeDue, recordMonitorRun } from "./monitors";
import {
  coerceHealthStatus,
  HEALTH_TIMEOUT_DEFAULT_MS,
  worstStatus,
  type HealthCheckChild,
  type HealthCheckConfig,
  type HealthCheckDefinition,
  type HealthCheckInput,
  PROVIDER_ID_RE,
  type HealthCheckKind,
  type HealthCheckResult,
  type HealthContainer,
  type HealthDeliveryItem,
  type HealthStatus,
  type ProviderCheckDetail,
  type SystemHealthPayload,
} from "@/lib/systemHealth";

type Seed = Omit<HealthCheckInput, "position" | "enabled" | "config"> & { config?: HealthCheckConfig };

const docker = (slug: string, name: string, group: string, target: string, critical = true): Seed =>
  ({ slug, name, group, kind: "docker", target, critical });
const http = (slug: string, name: string, group: string, target: string, critical = true): Seed =>
  ({ slug, name, group, kind: "http", target, critical });

/**
 * The product's own Compose services (TASK-1169 S2b). Each row names the
 * service id the default now targets and the container name a past release
 * seeded, so an untouched legacy default can be recognised and upgraded.
 */
const SERVICE_SEEDS: [slug: string, name: string, group: string, service: string, legacyContainer: string, critical?: boolean][] = [
  ["llm-bawt.app", "llm-bawt app", "Core", "llm-bawt.app", "llm-bawt-app"],
  ["llm-bawt.redis", "Redis", "Core", "llm-bawt.redis", "llm-bawt-redis"],
  ["llm-bawt.ops-reconciler", "Ops reconciler", "Core", "llm-bawt.ops-reconciler", "llm-bawt-ops-reconciler-1"],
  ["bridge.claude-code", "Claude Code bridge", "Agent bridges", "llm-bawt.claude-code-bridge", "llm-bawt-claude-code-bridge"],
  ["bridge.local-model", "Local model bridge", "Agent bridges", "llm-bawt.local-model-bridge", "llm-bawt-local-model-bridge", false],
  ["bawthub.frontend-prod", "BawtHub prod", "BawtHub", "bawthub.frontend-prod", "bawthub-frontend-prod-1"],
  ["bawthub.frontend-dev", "BawtHub dev", "BawtHub", "bawthub.frontend", "bawthub-frontend-1", false],
  ["bawthub.traefik", "Traefik", "BawtHub", "bawthub.traefik", "bawthub-traefik-1"],
  ["voice.backend", "Voice backend", "Voice", "bawthub.backend", "bawthub-backend-1"],
  ["voice.stt", "STT", "Voice", "bawthub.stt", "bawthub-stt-1"],
  ["voice.tts", "TTS", "Voice", "bawthub.tts", "bawthub-tts-1"],
  ["voice.pocket-tts", "Pocket TTS", "Voice", "bawthub.pocket-tts", "bawthub-pocket-tts-1", false],
  ["tools.crawl4ai", "Crawl4AI", "Tools", "llm-bawt.crawl4ai", "llm-bawt-crawl4ai", false],
  ["tools.playwright", "Playwright MCP", "Tools", "llm-bawt.playwright-mcp", "llm-bawt-playwright-mcp", false],
];
const serviceSeed = new Map(SERVICE_SEEDS.map(([slug, name, group, target, , critical = true]): [string, Seed] =>
  [slug, { slug, name, group, kind: "service", target, critical }]));
const seed = (slug: string) => serviceSeed.get(slug)!;

export const DEFAULT_HEALTH_CHECKS: Seed[] = [
  http("llm-bawt.internals", "llm-bawt internals", "Core", "{llm}/v1/health/checks"),
  // TASK-1704: one child row per botless maintenance job; a failing job (error
  // class, provider, credential, count) is a bell warning until it succeeds.
  http("llm-bawt.maintenance", "Maintenance model calls", "Core", "{llm}/v1/health/maintenance", false),
  seed("llm-bawt.app"), seed("llm-bawt.redis"), seed("llm-bawt.ops-reconciler"),
  seed("bridge.claude-code"), seed("bridge.local-model"),
  seed("bawthub.frontend-prod"), seed("bawthub.frontend-dev"),
  // TASK-1697: WHY dev is unhealthy (drift message + fix, or unreachable),
  // probed from this server: Traefik routes dev regardless of its health.
  // Gated on the dev service being deployed: an install without it skips this.
  { ...http("bawthub.frontend-dev-api", "BawtHub dev API", "BawtHub", "http://frontend:5173/api/health/live", false),
    config: { requiresService: "bawthub.frontend" } },
  seed("bawthub.traefik"),
  http("voice.pipeline", "Voice pipeline", "Voice", "http://backend:80/v1/health"),
  seed("voice.backend"), seed("voice.stt"), seed("voice.tts"), seed("voice.pocket-tts"),
  seed("tools.crawl4ai"), seed("tools.playwright"),
];

/**
 * TASK-2141: a tenant runs both products in one Compose project named by
 * TENANT_NAME, under its own service names (deploy/compose). Its defaults
 * target that project; host-only defaults (dev frontend, Traefik, the GPU
 * voice pair) don't exist there, and an optional overlay's service is gated on
 * being deployed, so a fresh install only watches what it runs.
 */
const TENANT_SERVICES: Record<string, [service: string, optional: boolean, name?: string]> = {
  "llm-bawt.app": ["app", false],
  "llm-bawt.redis": ["redis", false],
  "llm-bawt.ops-reconciler": ["ops-reconciler", true],
  "bridge.claude-code": ["agent-bridge", false],
  "bridge.local-model": ["local-model-bridge", true],
  "bawthub.frontend-prod": ["frontend", false, "BawtHub"],
  "voice.backend": ["voice-backend", true],
  "voice.pocket-tts": ["pocket-tts", true],
  "tools.crawl4ai": ["crawl4ai", true],
  "tools.playwright": ["playwright-mcp", true],
};
const TENANT_HTTP = new Set(["llm-bawt.internals", "llm-bawt.maintenance"]);
const PROJECT_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export function tenantDefaultHealthChecks(project: string): Seed[] {
  const seeds: Seed[] = [];
  for (const seed of DEFAULT_HEALTH_CHECKS) {
    if (TENANT_HTTP.has(seed.slug)) {
      seeds.push(seed);
    } else if (seed.slug === "voice.pipeline") {
      seeds.push({ ...seed, target: "http://voice-backend:80/v1/health", config: { requiresService: `${project}.voice-backend` } });
    } else if (TENANT_SERVICES[seed.slug]) {
      const [service, optional, name] = TENANT_SERVICES[seed.slug];
      const target = `${project}.${service}`;
      seeds.push({ ...seed, name: name ?? seed.name, target, ...(optional ? { config: { requiresService: target } } : {}) });
    }
  }
  return seeds;
}

function tenantProject(env: NodeJS.ProcessEnv): string | null {
  const project = env.TENANT_NAME;
  return project && PROJECT_RE.test(project) ? project : null;
}

/** The defaults for this install: a tenant's own set, else the two-project host set. */
export function defaultHealthChecks(env: NodeJS.ProcessEnv = process.env): Seed[] {
  const project = tenantProject(env);
  return project ? tenantDefaultHealthChecks(project) : DEFAULT_HEALTH_CHECKS;
}

/** The exact-container-name defaults a past release seeded, keyed by slug (TASK-1157). */
export const LEGACY_DOCKER_DEFAULT_HEALTH_CHECKS: Seed[] = SERVICE_SEEDS.map(
  ([slug, name, group, , container, critical = true]) => docker(slug, name, group, container, critical));

/**
 * Defaults a past release seeded for a service the product no longer ships.
 * Every install that seeded one would alarm on it forever, so the check list
 * deletes it, but only while it is still the untouched shipped default: an
 * edited row (any field, or `updatedAt` past `createdAt`) is the operator's
 * and stays. This is a runtime prune, not a migration, because a
 * data-transforming migration blocks copy-based tenant upgrades
 * (scripts/tenant-db-inventory.mjs). The OpenClaw bridge was removed in TASK-1439;
 * the native Codex bridge in TASK-2117 (TASK-2125), shipped in both the
 * service form and the earlier exact-container form, so a slug may list more
 * than one shipped shape.
 */
export const RETIRED_DEFAULT_HEALTH_CHECKS: Seed[] = [
  docker("bridge.openclaw", "OpenClaw bridge", "Agent bridges", "llm-bawt-openclaw-bridge"),
  { slug: "bridge.codex", name: "Codex bridge", group: "Agent bridges", kind: "service",
    target: "llm-bawt.codex-bridge", critical: true },
  docker("bridge.codex", "Codex bridge", "Agent bridges", "llm-bawt-codex-bridge"),
];

function seedRows(seeds: Seed[]) {
  return seeds.map((seed, position) => ({ ...seed, config: seed.config ?? {}, position }));
}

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
export async function adoptTenantDefaultHealthChecks(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const project = tenantProject(env);
  if (!project) return 0;
  const own = new Map(tenantDefaultHealthChecks(project).map((seed) => [seed.slug, seed]));
  const host = new Map(DEFAULT_HEALTH_CHECKS.map((seed) => [seed.slug, seed]));
  const rows = await prisma.healthCheck.findMany({ where: { slug: { in: [...host.keys()] } } });
  let changed = 0;
  for (const row of rows) {
    const shipped = host.get(row.slug)!;
    const tenant = own.get(row.slug);
    if (tenant === shipped || !isUntouchedSeed(row, shipped)) continue;
    const where = { id: row.id, updatedAt: row.updatedAt };
    changed += tenant
      ? (await prisma.healthCheck.updateMany({ where, data: {
        name: tenant.name, target: tenant.target, config: tenant.config ?? {}, updatedAt: row.createdAt,
      } })).count
      : (await prisma.healthCheck.deleteMany({ where })).count;
  }
  return changed;
}

/** Delete retired defaults that are still untouched; returns how many. Idempotent. */
export async function pruneRetiredDefaultHealthChecks(): Promise<number> {
  const slugs = [...new Set(RETIRED_DEFAULT_HEALTH_CHECKS.map((seed) => seed.slug))];
  const rows = await prisma.healthCheck.findMany({ where: { slug: { in: slugs } } });
  let pruned = 0;
  for (const row of rows) {
    if (!RETIRED_DEFAULT_HEALTH_CHECKS.some((seed) => seed.slug === row.slug && isUntouchedSeed(row, seed))) continue;
    // Keyed on the read's updatedAt: an edit that lands in between keeps the row.
    const { count } = await prisma.healthCheck.deleteMany({ where: { id: row.id, updatedAt: row.updatedAt } });
    pruned += count;
  }
  return pruned;
}

type Upgrade = { converted: number; complete: boolean };

/**
 * TASK-1169 S2b: move `kind=docker` rows onto Compose service ids. A runtime
 * upgrade like the retired prune, not a data migration:
 *  - an untouched legacy default becomes its service default and stays
 *    untouched (`updatedAt` kept at `createdAt`);
 *  - an operator's docker row converts only when a fresh inventory has exactly
 *    one service with an instance named its target; every other field is kept
 *    and an activity row records it;
 *  - anything else stays `kind=docker` (shown as a legacy container target).
 * Unavailable or stale observations write nothing to operator rows and leave
 * the pass incomplete so a later call retries. Writes are keyed on the read's
 * `updatedAt`, so a concurrent edit wins. An operator row's conversion and its
 * audit row commit together or not at all; a failed one also retries later.
 */
export async function upgradeLegacyDockerHealthChecks(ops: OpsHealthClient): Promise<Upgrade> {
  const legacy = new Map(LEGACY_DOCKER_DEFAULT_HEALTH_CHECKS.map((seed) => [seed.slug, seed]));
  const rows = await prisma.healthCheck.findMany({ where: { kind: "docker" } });
  let converted = 0;
  const edited: Row[] = [];
  for (const row of rows) {
    const shipped = legacy.get(row.slug);
    if (shipped && isUntouchedSeed(row, shipped)) {
      const { count } = await prisma.healthCheck.updateMany({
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
  let complete = true;
  for (const row of edited) {
    const matches = [...services].filter(([, instances]) => instances.some((i) => i.name === row.target));
    if (matches.length !== 1) continue;
    const [serviceId] = matches[0];
    try {
      converted += await prisma.$transaction(async (tx) => {
        const { count } = await tx.healthCheck.updateMany({
          where: { id: row.id, updatedAt: row.updatedAt, kind: "docker", target: row.target },
          data: { kind: "service", target: serviceId },
        });
        if (count) await tx.agentActivity.create({ data: activityRow({
          type: "health_check.converted", actorType: "system", actorId: "system-health",
          meta: { healthCheckId: row.id, slug: row.slug, fromKind: "docker", fromTarget: row.target, toKind: "service", toTarget: serviceId },
        }) });
        return count;
      });
    } catch (error) {
      complete = false;
      console.warn(`[systemHealth] converting health check ${row.slug} failed:`, error);
    }
  }
  return { converted, complete };
}

/**
 * Defaults introduced after installs already seeded their table (TASK-1704).
 * Each is inserted when its slug is absent, so existing installs get it. To
 * keep an operator's "remove" final, deleting one of these disables it instead
 * of dropping the row (see `isIntroducedDefault`).
 */
export const INTRODUCED_DEFAULT_SLUGS: readonly string[] = ["llm-bawt.maintenance"];

export function isIntroducedDefault(slug: string): boolean {
  return INTRODUCED_DEFAULT_SLUGS.includes(slug);
}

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

type Row = Awaited<ReturnType<typeof prisma.healthCheck.findMany>>[number];

export function toDefinition(row: Row): HealthCheckDefinition {
  const config = row.config && typeof row.config === "object" && !Array.isArray(row.config)
    ? (row.config as HealthCheckConfig) : {};
  return {
    id: row.id, slug: row.slug, name: row.name, group: row.group,
    kind: row.kind as HealthCheckKind, target: row.target, config,
    enabled: row.enabled, critical: row.critical, position: row.position,
  };
}

// Once per process: nothing re-creates a retired default after it is pruned.
let retiredPrune: Promise<unknown> | null = null;
// Once per process after a complete pass; an incomplete one (ops unavailable) retries next list.
let dockerUpgrade: Promise<unknown> | null = null;
// Once per process: a tenant's adopted rows stay its defaults.
let tenantAdopt: Promise<unknown> | null = null;

export async function listHealthChecks(ops: OpsHealthClient = new OpsHealthClient()): Promise<HealthCheckDefinition[]> {
  await ensureHealthChecksSeeded();
  retiredPrune ??= pruneRetiredDefaultHealthChecks().catch((error: unknown) => {
    retiredPrune = null;
    console.warn("[systemHealth] retired default health-check prune failed:", error);
  });
  await retiredPrune;
  dockerUpgrade ??= upgradeLegacyDockerHealthChecks(ops).then(({ complete }) => {
    if (!complete) dockerUpgrade = null;
  }, (error: unknown) => {
    dockerUpgrade = null;
    console.warn("[systemHealth] legacy docker health-check upgrade failed:", error);
  });
  await dockerUpgrade;
  // After the docker upgrade, which moves legacy tenant rows onto host ids first.
  tenantAdopt ??= adoptTenantDefaultHealthChecks().catch((error: unknown) => {
    tenantAdopt = null;
    console.warn("[systemHealth] tenant default health-check adoption failed:", error);
  });
  await tenantAdopt;
  const rows = await prisma.healthCheck.findMany({ orderBy: [{ position: "asc" }, { name: "asc" }] });
  return rows.map(toDefinition);
}

/* ── Evaluation (pure; unit-tested) ─────────────────────────────── */

type Verdict = { status: HealthStatus; reason: string | null; advisory?: boolean; children?: HealthCheckChild[]; containers?: HealthContainer[]; provider?: ProviderCheckDetail; lastActivityAt?: string | null };

export function evaluateContainer(state: OpsContainerState | null): Verdict {
  if (!state) return { status: "down", reason: "container not found" };
  if (state.State !== "running") return { status: "down", reason: `container ${state.State}` };
  if (state.Health === "unhealthy") return { status: "down", reason: "healthcheck unhealthy" };
  if (state.Health === "starting") return { status: "degraded", reason: "healthcheck starting" };
  return { status: "ok", reason: null };
}

/**
 * Generic HTTP verdict. Body conventions (both optional):
 *  - `{checks:[{name,status,reason}]}` → child rows; parent = worst child
 *  - top-level boolean fields that are `false` (e.g. voice `stt_up:false`) → down
 */
/** ≤400 chars, keeping the head AND the tail: remediation usually ends a message. */
function clip(text: string, max = 400): string {
  if (text.length <= max) return text;
  const tail = 160;
  return `${text.slice(0, max - tail - 3)}...${text.slice(-tail)}`;
}

/** Health responses are external input; malformed structured rows stay out of the view. */
function deliveryItems(value: unknown): HealthDeliveryItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): HealthDeliveryItem[] => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const item = row as Record<string, unknown>;
    if (typeof item.id !== "string" || !item.id
      || typeof item.status !== "string" || typeof item.target !== "string"
      || typeof item.sender !== "string" || typeof item.wait !== "string"
      || typeof item.detail !== "string" || typeof item.degraded !== "boolean"
      || typeof item.age_seconds !== "number" || !Number.isFinite(item.age_seconds)
      || item.age_seconds < 0) return [];
    return [{
      id: item.id, status: item.status, target: item.target, sender: item.sender,
      task_id: typeof item.task_id === "string" && item.task_id ? item.task_id : null,
      age_seconds: item.age_seconds, wait: item.wait, detail: item.detail,
      degraded: item.degraded,
      ...(typeof item.behind === "string" || item.behind === null ? { behind: item.behind } : {}),
    }];
  });
}

/** The value at a dotted JSON path (`$.a.b.0`), or undefined. */
export function jsonPathValue(body: unknown, path: string): unknown {
  let node: unknown = body;
  for (const key of path.replace(/^\$\./, "").split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** Seconds since a timestamp: ISO string, or epoch seconds/milliseconds. */
function ageSeconds(value: unknown, nowMs: number): number | null {
  let ms: number;
  if (typeof value === "number" && Number.isFinite(value)) ms = value > 1e12 ? value : value * 1000;
  else if (typeof value === "string" && value.trim()) ms = Date.parse(value);
  else return null;
  return Number.isFinite(ms) ? (nowMs - ms) / 1000 : null;
}

/** TASK-1712: the optional assertion and freshness rules on a 2xx body. */
export function evaluateBodyRules(body: unknown, config: HealthCheckConfig, nowMs = Date.now()): Verdict | null {
  if (config.assert) {
    const actual = jsonPathValue(body, config.assert.path);
    if (actual !== config.assert.equals) {
      return { status: "down", reason: clip(`${config.assert.path} is ${actual === undefined ? "missing" : JSON.stringify(actual)}, expected ${JSON.stringify(config.assert.equals)}`) };
    }
  }
  if (config.freshness) {
    const { path, maxAgeSeconds, value: kind = "timestamp" } = config.freshness;
    const raw = jsonPathValue(body, path);
    const age = kind === "age" ? (typeof raw === "number" && Number.isFinite(raw) ? raw : null) : ageSeconds(raw, nowMs);
    if (age === null) return { status: "down", reason: clip(`${path} is ${raw === undefined ? "missing" : "not a " + kind}`) };
    if (age > maxAgeSeconds) return { status: "down", reason: `stale: ${path} is ${Math.round(age)}s old (max ${maxAgeSeconds}s)` };
  }
  return null;
}

export function evaluateHttp(httpStatus: number, body: unknown, config: HealthCheckConfig, nowMs = Date.now()): Verdict {
  const statusOk = config.expectStatus ? httpStatus === config.expectStatus : httpStatus >= 200 && httpStatus < 300;
  if (!statusOk) {
    // TASK-1697: a failing service's own explanation (e.g. the stale-Prisma
    // drift message with its fix) is the alert, not just the status code.
    const why = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).error : null;
    const detail = typeof why === "string" && why.trim() ? `: ${clip(why.trim())}` : "";
    return { status: "down", reason: `HTTP ${httpStatus}${detail}` };
  }
  const ruled = evaluateBodyRules(body, config, nowMs);
  if (ruled) return ruled;
  // A row with explicit rules is judged by them, not by stray false fields.
  if (config.assert || config.freshness) return { status: "ok", reason: null };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { status: "ok", reason: null };
  const record = body as Record<string, unknown>;
  if (Array.isArray(record.checks)) {
    const children: HealthCheckChild[] = record.checks
      .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
      .map((c) => ({
        name: String(c.name ?? "check"),
        status: coerceHealthStatus(c.status),
        reason: typeof c.reason === "string" && c.reason ? c.reason : null,
        ...(typeof c.episode === "string" && c.episode ? { episode: clip(c.episode) } : {}),
        ...(c.asleep === true ? { asleep: true } : {}),
        ...(c.name === "deliveries.queue" && Array.isArray(c.items) ? { items: deliveryItems(c.items) } : {}),
        ...(c.name === "deliveries.queue" && typeof c.item_count === "number"
          && Number.isSafeInteger(c.item_count) && c.item_count >= 0 ? { item_count: c.item_count } : {}),
      }));
    const status = worstStatus(children.map((c) => c.status));
    const failing = children.filter((c) => c.status !== "ok").map((c) => c.name);
    return { status, reason: failing.length ? failing.join(", ") : null, children };
  }
  const falses = Object.entries(record).filter(([, v]) => v === false).map(([k]) => k);
  return falses.length ? { status: "down", reason: falses.join(", ") } : { status: "ok", reason: null };
}

export function aggregateStatus(results: Pick<HealthCheckResult, "status" | "critical">[]): HealthStatus {
  let status: HealthStatus = "ok";
  for (const r of results) {
    if (r.status === "down" && r.critical) return "down";
    if (r.status !== "ok") status = "degraded";
  }
  return status;
}

/* ── Execution ──────────────────────────────────────────────────── */

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * TASK-1169 S2b verdict for a Compose service. Each instance is good (running,
 * health null or healthy), starting (running, health starting) or bad (not
 * running, unhealthy, or restart-looping). `null` = the fresh inventory did
 * not observe it.
 */
export function evaluateService(instances: OpsServiceInstance[] | null, nowMs = Date.now()): Verdict {
  if (instances === null) return { status: "down", reason: "service not observed" };
  const containers = instances.map(({ name, state, health, startedAt, restartCount }) =>
    ({ name, state, health, startedAt, restartCount }));
  return { ...serviceVerdict(instances, nowMs), containers };
}

/**
 * TASK-3193: status comes only from current state (not running, restarting,
 * exited, unhealthy). A recent auto-restart of a running container is an
 * informational note on an ok row, never the status. A real crash loop
 * (TASK-2475) sits in Docker's restart backoff, so most samples see it
 * "restarting" and it reads as down from current state alone. A recreate
 * resets RestartCount to 0 and is not a restart.
 */
export const RESTART_NOTE_WINDOW_MS = 10 * 60_000;
function restartNote(instances: OpsServiceInstance[], nowMs: number): string | null {
  const recent = instances
    .filter((i) => (i.restartCount ?? 0) > 0 && i.startedAt !== null)
    .map((i) => nowMs - Date.parse(i.startedAt!))
    .filter((ms) => ms >= 0 && ms < RESTART_NOTE_WINDOW_MS);
  if (!recent.length) return null;
  const minutes = Math.floor(Math.min(...recent) / 60_000);
  return minutes < 1 ? "restarted under a minute ago" : `restarted ${minutes} min ago`;
}

function serviceVerdict(instances: OpsServiceInstance[], nowMs: number): Verdict {
  if (!instances.length) return { status: "down", reason: "no instances" };
  const bad = instances.filter((i) => i.state !== "running" || i.health === "unhealthy");
  const starting = instances.filter((i) => i.state === "running" && i.health === "starting");
  const n = instances.length;
  if (!bad.length && !starting.length) return { status: "ok", reason: restartNote(instances, nowMs) };
  if (bad.length === n) {
    if (n > 1) return { status: "down", reason: `${n}/${n} instances down` };
    const [only] = bad;
    return { status: "down", reason: only.state !== "running" ? `container ${only.state}` : "healthcheck unhealthy" };
  }
  const parts = [bad.length ? `${bad.length}/${n} instances down` : null,
    starting.length ? `${starting.length}/${n} healthcheck starting` : null].filter(Boolean);
  return { status: "degraded", reason: parts.join(", ") };
}

/** Missing observation is NOT evidence that a monitored service is down. */
export async function observeService(ops: OpsHealthClient, id: string, timeoutMs: number): Promise<Verdict> {
  try {
    return evaluateService(await withTimeout(ops.service(id), timeoutMs));
  } catch (error) {
    return { status: "degraded", reason: `Service observation unavailable: ${error instanceof Error ? error.message : "ops health unavailable"}` };
  }
}

/** Missing observation is NOT evidence that a monitored container is down. */
export async function observeContainer(ops: OpsHealthClient, target: string, timeoutMs: number): Promise<Verdict> {
  try {
    return evaluateContainer(await withTimeout(ops.container(target), timeoutMs));
  } catch (error) {
    return { status: "degraded", reason: `Container observation unavailable: ${error instanceof Error ? error.message : "ops health unavailable"}` };
  }
}

/* ── Provider accounts (TASK-2104) ─────────────────────────────── */

export const PROVIDER_CHECK_SLUG_PREFIX = "provider.";

/**
 * A provider's own report → a check verdict. `offline` (a self-hosted server
 * that's switched off) is not an action item, so it stays `ok` with an
 * "Offline" reason; `unconfigured` likewise. Broken credentials are `down`,
 * expiring ones `degraded` and `advisory` (a warning, not a failure).
 */
export function evaluateProvider(entry: ProviderCheckDetail | undefined): Verdict {
  if (!entry) return { status: "degraded", reason: "provider not reported by llm-bawt" };
  const detail = entry.detail ? `: ${entry.detail}` : "";
  switch (entry.state) {
    case "ok": return { status: "ok", reason: null, provider: entry };
    case "offline": return { status: "ok", reason: `Offline${detail}`, provider: entry };
    case "unconfigured": return { status: "ok", reason: "Not configured", provider: entry };
    // Still working, just expiring: visible, but not an outage (TASK-2679).
    case "warning": return { status: "degraded", advisory: true, reason: entry.detail ?? "credential expiring", provider: entry };
    case "broken": return { status: "down", reason: entry.detail ?? (entry.endpoint ? "server not working" : "credential broken"), provider: entry };
    default: return { status: "degraded", reason: entry.detail ?? "health unknown", provider: entry };
  }
}

function providerEntry(value: unknown): ProviderCheckDetail | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.state !== "string") return null;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const text = (x: unknown) => (typeof x === "string" ? x : null);
  return {
    id: v.id, label: text(v.label) ?? v.id, state: v.state as ProviderCheckDetail["state"],
    detail: text(v.detail), expires_at: num(v.expires_at), last_refresh_at: num(v.last_refresh_at),
    fix: text(v.fix), endpoint: v.endpoint === true,
    category: text(v.category), description: text(v.description),
    credential_help: text(v.credential_help), setup_url: text(v.setup_url),
  };
}

/** One GET {llm}/v1/providers/health per run, shared by every provider row. */
export async function fetchProviderHealth(timeoutMs = HEALTH_TIMEOUT_DEFAULT_MS): Promise<Map<string, ProviderCheckDetail>> {
  const url = `${(await resolveLlmUrl()).replace(/\/+$/, "")}/v1/providers/health`;
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`llm-bawt provider health HTTP ${response.status}`);
  const body = (await response.json()) as { providers?: unknown };
  const out = new Map<string, ProviderCheckDetail>();
  for (const raw of Array.isArray(body.providers) ? body.providers : []) {
    const entry = providerEntry(raw);
    if (entry) out.set(entry.id, entry);
  }
  return out;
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

/** One check's verdict. Exported for tests. */
export async function runOne(check: HealthCheckDefinition, ops: OpsHealthClient, providers: () => Promise<Map<string, ProviderCheckDetail>>): Promise<Verdict> {
  const timeoutMs = check.config.timeoutMs ?? HEALTH_TIMEOUT_DEFAULT_MS;
  if (check.kind === "provider") {
    try {
      return evaluateProvider((await providers()).get(check.target));
    } catch (error) {
      // llm-bawt itself being down is reported once, by its own check; don't
      // invent one outage per provider row.
      return { status: "ok", reason: `Provider health unavailable: ${fetchFailure(error)}` };
    }
  }
  if (check.kind === "service") return observeService(ops, check.target, timeoutMs);
  // Legacy exact-container-name target (TASK-1173 removes the kind).
  if (check.kind === "docker") return observeContainer(ops, check.target, timeoutMs);
  if (check.kind === "heartbeat") return observeHeartbeat(check.id, check.config);
  if (check.kind === "alert") return observeAlert(check.target, check.config);
  const url = check.target.startsWith("{llm}")
    ? `${(await resolveLlmUrl()).replace(/\/+$/, "")}${check.target.slice("{llm}".length)}`
    : check.target;
  const history = check.config.haHistory;
  const nowMs = Date.now();
  const probeUrl = history ? `${url.replace(/\/+$/, "")}${historyPath(history.entity, nowMs, history.windowSeconds ?? 3600)}` : url;
  const headers: Record<string, string> = {};
  if (check.config.bearerSecret) {
    try {
      headers.Authorization = `Bearer ${await monitorCredential(check.config.bearerSecret)}`;
    } catch (error) {
      return { status: "down", reason: `credential unavailable (${error instanceof Error ? error.message : "unknown"})` };
    }
  }
  const probe = await fetchProbe(probeUrl, headers, timeoutMs);
  if (!probe.ok) return probe.verdict;
  const { response } = probe;
  if ((response.status === 401 || response.status === 403) && check.config.bearerSecret) forgetMonitorCredential(check.config.bearerSecret);
  const text = await response.text();
  const body = parseJsonOrNull(text);
  if (history) {
    const newest = newestHistoryChange(body, history.entity);
    return { ...evaluateHaHistory(response.status, body, history, nowMs), lastActivityAt: newest === null ? null : new Date(newest).toISOString() };
  }
  return { ...evaluateHttp(response.status, body, check.config), lastActivityAt: freshnessTimestamp(body, check.config) };
}

/** TASK-3140: the timestamp a freshness rule reads, as ISO; null for age rules or no usable value. */
export function freshnessTimestamp(body: unknown, config: HealthCheckConfig): string | null {
  if (!config.freshness || config.freshness.value === "age") return null;
  // ageSeconds measured from epoch 0 is minus the timestamp in seconds.
  const sinceEpoch = ageSeconds(jsonPathValue(body, config.freshness.path), 0);
  return sinceEpoch === null ? null : new Date(-sinceEpoch * 1000).toISOString();
}

/**
 * TASK-3140: which service check an HTTP check tests from inside. A row
 * gated on a service, an `{llm}` URL (llm-bawt's app) or a URL whose host is
 * a Compose service name belongs to that service's check; anything else
 * (an outside address) stands alone.
 */
export function partOfService(check: Pick<HealthCheckDefinition, "kind" | "target" | "config">, services: Pick<HealthCheckDefinition, "slug" | "target">[]): string | null {
  if (check.kind !== "http") return null;
  const byTarget = (target: string) => services.find((s) => s.target === target)?.slug ?? null;
  if (check.config.requiresService) return byTarget(check.config.requiresService);
  if (check.target.startsWith("{llm}")) return byTarget("llm-bawt.app");
  let host: string;
  try { host = new URL(check.target).hostname; } catch { return null; }
  const matches = services.filter((s) => s.target.slice(s.target.indexOf(".") + 1) === host);
  return matches.length === 1 ? matches[0].slug : null;
}

/**
 * TASK-2458: one HTTP probe. Ordinary checks keep fetch's default redirect
 * following. A request carrying a credential refuses redirects (so it never
 * forwards the header elsewhere) and reports failures only by timeout or
 * socket code: fetch errors can embed a rejected header value verbatim.
 * Tagged result: the server's fetch is undici's, whose Response is not the
 * global class, so callers must not tell outcomes apart with instanceof.
 */
export type ProbeResult = { ok: true; response: Response } | { ok: false; verdict: Verdict };

export async function fetchProbe(url: string, headers: Record<string, string>, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<ProbeResult> {
  const authenticated = Object.keys(headers).length > 0;
  try {
    const response = await fetchImpl(url, {
      cache: "no-store", headers, signal: AbortSignal.timeout(timeoutMs), ...(authenticated ? { redirect: "error" as const } : {}),
    });
    return { ok: true, response };
  } catch (error) {
    return { ok: false, verdict: { status: "down", reason: `unreachable (${authenticated ? safeFetchFailure(error) : fetchFailure(error)})` } };
  }
}

/** A fetch failure description that never includes error text. */
function safeFetchFailure(error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError") return "timed out";
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : "request failed";
}

/** TASK-2458: verdict for a Home Assistant recorder-history probe. */
export function evaluateHaHistory(status: number, body: unknown, history: NonNullable<HealthCheckConfig["haHistory"]>, nowMs: number): Verdict {
  if (status < 200 || status >= 300) return { status: "down", reason: `HTTP ${status}` };
  const newest = newestHistoryChange(body, history.entity);
  if (newest === null) return { status: "down", reason: `no recorded history for ${history.entity}` };
  const age = Math.max(0, Math.round((nowMs - newest) / 1000));
  return age <= history.maxAgeSeconds
    ? { status: "ok", reason: null }
    : { status: "down", reason: `newest recorded change of ${history.entity} is ${age}s old (max ${history.maxAgeSeconds}s)` };
}

/** "fetch failed" says nothing; name the socket error (ECONNREFUSED, timeout…). */
export function fetchFailure(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === "TimeoutError") return "timed out";
  const cause = (error as { cause?: { code?: unknown; message?: unknown } }).cause;
  if (cause && typeof cause.code === "string") return cause.code;
  if (cause && typeof cause.message === "string") return cause.message;
  return error.message;
}

function parseJsonOrNull(text: string): unknown {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

/**
 * slug → when it entered its current status. Process-local, so a status this
 * process first saw (at startup, or a new check) may be older than that:
 * `atLeast` marks `since` as a lower bound rather than when it began.
 */
const statusSince = new Map<string, { status: HealthStatus; since: string; atLeast: boolean }>();

export function trackSince(slug: string, status: HealthStatus, now: string): { since: string; sinceAtLeast: boolean } {
  const prev = statusSince.get(slug);
  if (prev && prev.status === status) return { since: prev.since, sinceAtLeast: prev.atLeast };
  const atLeast = !prev;
  statusSince.set(slug, { status, since: now, atLeast });
  return { since: now, sinceAtLeast: atLeast };
}

/**
 * Default sleep links, by slug. Kept out of the seeds' config on purpose: the
 * shipped seed shape is what recognises an untouched default row (tenant
 * adoption, retired-default pruning), so it must not change under old rows.
 * Moshi TTS idle-sleeps on purpose (TASK-1678); the voice pipeline says so.
 */
const DEFAULT_SLEEP_REPORTERS: Record<string, { check: string; child: string }> = {
  "voice.tts": { check: "voice.pipeline", child: "tts" },
};

/** The check whose body reports this row asleep on purpose. A row's own config
 * wins; otherwise the default link applies while the row's kind and target are
 * still the shipped default's, so an operator-retargeted row is left alone. */
export function sleepReporter(check: HealthCheckDefinition): { check: string; child: string } | undefined {
  if (check.config.sleepReportedBy) return check.config.sleepReportedBy;
  const link = DEFAULT_SLEEP_REPORTERS[check.slug];
  if (!link) return undefined;
  for (const seeds of [defaultHealthChecks(), DEFAULT_HEALTH_CHECKS]) {
    const seed = seeds.find((s) => s.slug === check.slug);
    if (seed && seed.kind === check.kind && seed.target === check.target) return link;
  }
  return undefined;
}

/**
 * TASK-2327: a row that is not OK only because its service is asleep on
 * purpose reads OK + Asleep, with the reporter's reason. It needs the
 * reporter's own word (`asleep: true` on a healthy child); an unreachable
 * reporter, an old body without `checks`, or a failed wake changes nothing.
 */
export function applySleepReports(results: HealthCheckResult[], definitions: HealthCheckDefinition[]): HealthCheckResult[] {
  const bySlug = new Map(results.map((r) => [r.slug, r]));
  const links = new Map<string, { check: string; child: string }>();
  for (const definition of definitions) {
    const link = sleepReporter(definition);
    if (link) links.set(definition.slug, link);
  }
  return results.map((result) => {
    const link = links.get(result.slug);
    if (!link || result.status === "ok") return result;
    const child = bySlug.get(link.check)?.children?.find((c) => c.name === link.child);
    if (!child?.asleep || child.status !== "ok") return result;
    return { ...result, status: "ok", reason: child.reason ?? "Asleep", asleep: true };
  });
}

async function timed(check: Pick<HealthCheckResult, "id" | "slug" | "name" | "group" | "kind" | "critical">, run: () => Promise<Verdict>): Promise<HealthCheckResult> {
  const started = performance.now();
  let verdict: Verdict;
  try {
    verdict = await run();
  } catch (error) {
    verdict = { status: "down", reason: error instanceof Error ? error.message : String(error) };
  }
  return {
    ...check,
    ...verdict,
    latencyMs: Math.round(performance.now() - started),
    // Set by withSince once every verdict, sleep reports included, is final.
    since: null,
  };
}

function withSince(result: HealthCheckResult, now: string): HealthCheckResult {
  return { ...result, ...trackSince(result.slug, result.status, now) };
}

function defaultDefinitions(): HealthCheckDefinition[] {
  return seedRows(defaultHealthChecks()).map((row) => ({ ...row, id: "", enabled: true }));
}

/** The one BawtHub DB liveness probe — shared by GET /api/health (container healthcheck) and the aggregate. Returns latency ms; throws on failure. */
export async function pingDatabase(timeoutMs = HEALTH_TIMEOUT_DEFAULT_MS): Promise<number> {
  const started = performance.now();
  await withTimeout(prisma.$queryRaw`SELECT 1`, timeoutMs);
  return Math.round(performance.now() - started);
}

const DB_CHECK = { id: null, slug: "bawthub.database", name: "BawtHub database", group: "BawtHub", kind: "builtin" as const, critical: true };

/**
 * TASK-1697: drop checks whose `config.requiresService` isn't deployed here.
 * Only observed instances keep a check; an unobserved service or an ops
 * outage skips it (the ops.health built-in already reports the outage), so a
 * tenant without the dev frontend never alarms on it.
 */
/** A row's own requiresService wins. A row seeded before the gate existed
 * (config without it) inherits the default's, but only while its kind and
 * target are still the default's; an operator-edited row is left alone. */
function requiredService(check: HealthCheckDefinition): string | undefined {
  if (check.config.requiresService) return check.config.requiresService;
  // TASK-2141: a tenant may still hold a host-shipped row adoption left alone
  // (e.g. the pre-gate dev-API shape), so the host set's gate applies too.
  for (const seeds of [defaultHealthChecks(), DEFAULT_HEALTH_CHECKS]) {
    const seed = seeds.find((s) => s.slug === check.slug);
    if (seed && seed.kind === check.kind && seed.target === check.target && seed.config?.requiresService) {
      return seed.config.requiresService;
    }
  }
  return undefined;
}

export async function dropUndeployed(
  definitions: HealthCheckDefinition[],
  ops: Pick<OpsHealthClient, "service">,
): Promise<HealthCheckDefinition[]> {
  const kept = await Promise.all(definitions.map(async (check) => {
    const required = requiredService(check);
    if (!required) return true;
    try {
      return ((await ops.service(required)) ?? []).length > 0;
    } catch {
      return false;
    }
  }));
  return definitions.filter((_, i) => kept[i]);
}

/** Last result per slug, reused for rows whose interval isn't due yet. */
const lastResults = new Map<string, { signature: string; result: HealthCheckResult }>();

/** Everything a reused result depends on. */
export function definitionSignature(check: HealthCheckDefinition): string {
  return JSON.stringify([check.id, check.kind, check.target, check.name, check.group, check.critical, check.config]);
}

/** One wake sweep at a time; it runs beside the health run, never blocking it. */
let wakeSweep: Promise<void> | null = null;
function startWakeSweep(definitions: HealthCheckDefinition[]): void {
  if (wakeSweep) return;
  wakeSweep = sendMonitorWakes(definitions)
    .catch((error: unknown) => console.warn("[monitors] wake sweep failed:", error instanceof Error ? error.message : error))
    .then(() => sweepFeedbackNotices())
    .catch((error: unknown) => console.warn("[feedback] notice sweep failed:", error instanceof Error ? error.message : error))
    .finally(() => { wakeSweep = null; });
}

/** Test seam. */
export function resetIntervalResults(): void {
  lastResults.clear();
}

/**
 * TASK-1712: write the damped state for freshly probed checks (the monitor
 * writer only), then show the persisted `since` and the open episode instead
 * of this process's guess. TASK-3921: a server that doesn't write reads them
 * too. Both servers' verdicts reach the same windows, and the bell keys a
 * dismissal by the episode, so they must name one outage the same way. A
 * failure leaves the page on the process-local values.
 */
async function withMonitorState(
  checks: HealthCheckResult[], definitions: HealthCheckDefinition[], probed: Set<string>, now: string,
): Promise<HealthCheckResult[]> {
  try {
    if (monitorsWriterEnabled()) {
      const configs = new Map(definitions.map((d) => [d.slug, d.config]));
      const fresh = checks.filter((c) => c.kind === "builtin" || probed.has(c.slug));
      await recordMonitorRun(fresh.map((c) => ({ slug: c.slug, status: c.status, reason: c.reason, config: configs.get(c.slug) ?? {} })), new Date(now));
      startWakeSweep(definitions);
    } else if (!(await monitorsRecentlyWritten(new Date(now)))) {
      // Nobody keeps the state current, so an episode left open means nothing.
      return checks;
    }
    const phases = await monitorSince(checks.map((c) => c.slug));
    const open = await openEpisodes(checks.map((c) => c.slug));
    return checks.map((c) => {
      // The bell keys an outage by its episode, so a dismissal sticks to it.
      const withEpisode = open.has(c.slug) && c.status !== "ok"
        ? { ...c, episode: open.get(c.slug), ...(c.since ? { failingSince: c.since } : {}) } : c;
      // The damped phase's start applies only while the raw status agrees
      // with it; a first failure (or recovery) keeps its own fresh `since`.
      const phase = phases.get(c.slug);
      if (!phase || phase.state !== (c.status === "ok" ? "up" : "down")) return withEpisode;
      return { ...withEpisode, since: phase.since.toISOString(), sinceAtLeast: false };
    });
  } catch (error) {
    console.warn("[systemHealth] monitor state skipped:", error instanceof Error ? error.message : error);
    return checks;
  }
}

/** `probe` names one check to run now even if its intervalSeconds isn't due (an explicit test). */
export async function runSystemHealth({ probe }: { probe?: string } = {}): Promise<SystemHealthPayload> {
  const now = new Date().toISOString();
  // Built-in: the check list itself lives in this DB, so it can't be a row.
  const db = await timed(DB_CHECK, async () => {
    await pingDatabase();
    return { status: "ok", reason: null };
  });
  // DB down → run the seed defaults so container rows still report.
  const ops = new OpsHealthClient();
  let definitions: HealthCheckDefinition[];
  try {
    definitions = db.status === "ok" ? (await listHealthChecks(ops)).filter((c) => c.enabled) : defaultDefinitions();
  } catch {
    definitions = defaultDefinitions();
  }
  definitions = await dropUndeployed(definitions, ops);
  // At most one provider-health call per run, shared by every provider row,
  // and none when no provider row is enabled.
  let providerFetch: Promise<Map<string, ProviderCheckDetail>> | null = null;
  const providers = () => (providerFetch ??= fetchProviderHealth());
  // Collector readiness is a built-in dependency of enabled service/Docker
  // checks, not sixteen invented outages when the observation path is down.
  const paths = {
    services: definitions.some((check) => check.kind === "service"),
    containers: definitions.some((check) => check.kind === "docker"),
  };
  const opsChecks = paths.services || paths.containers
    ? [timed({ id: null, slug: "ops.health", name: "Ops health service", group: "Core", kind: "builtin", critical: true },
      () => ops.health(paths))] : [];
  // TASK-1712: a row with intervalSeconds reuses its last result until due.
  const nowMs = Date.parse(now);
  const probed = new Set<string>();
  const signatures = new Map(definitions.map((check) => [check.slug, definitionSignature(check)]));
  const results = await Promise.all([...opsChecks, ...definitions.map((check) => {
    // Reuse only the result of this exact definition: an edit, or a row
    // recreated under the same slug, probes again at once.
    const previous = lastResults.get(check.slug);
    if (previous && previous.signature === signatures.get(check.slug) && check.slug !== probe && !probeDue(check.slug, check.config, nowMs)) {
      return Promise.resolve(previous.result);
    }
    probed.add(check.slug);
    noteProbed(check.slug, nowMs);
    return timed({ id: check.id || null, slug: check.slug, name: check.name, group: check.group, kind: check.kind, critical: check.critical },
      () => runOne(check, ops, providers));
  })]);
  for (const result of results) {
    const signature = signatures.get(result.slug);
    if (signature) lastResults.set(result.slug, { signature, result });
  }
  const services = definitions.filter((d) => d.kind === "service");
  const parents = new Map(definitions.map((d) => [d.slug, partOfService(d, services)]));
  let checks = [db, ...applySleepReports(results, definitions)]
    .map((check) => withSince(parents.get(check.slug) ? { ...check, partOf: parents.get(check.slug) } : check, now));
  checks = await withMonitorState(checks, definitions, probed, now);
  const summary: Record<HealthStatus, number> = { ok: 0, degraded: 0, down: 0 };
  for (const c of checks) summary[c.status] += 1;
  return { status: aggregateStatus(checks), checkedAt: now, summary, checks };
}

/**
 * TASK-2104: checks run on the server's own timer, not per request. Every
 * SYSTEM_HEALTH_INTERVAL_MS the timer runs them once (single-flight), and
 * GET /api/system/health serves that cached verdict, so probe cost doesn't
 * depend on how many tabs or devices are polling. A request runs the checks
 * only when there is no usable result (cold start, after a check edit, or a
 * stalled timer) or for an explicit `fresh` refresh, and even then concurrent
 * callers join one run. A check edit invalidates the cache.
 */
/** Reconciliation only (TASK-2105): ops changes arrive via watchOpsHealthChanges;
 * this timer covers DB/HTTP/provider checks and staleness. */
export const SYSTEM_HEALTH_INTERVAL_MS = 60_000;
/** Reuse window; longer than the interval so a GET between ticks never runs probes. */
export const SYSTEM_HEALTH_CACHE_MS = 90_000;
type HealthCacheState = {
  cached: { at: number; payload: SystemHealthPayload } | null;
  inflight: { generation: number; promise: Promise<SystemHealthPayload>; repeat?: Promise<{ payload: SystemHealthPayload; cached: boolean }> } | null;
  generation: number;
};
const healthCache: HealthCacheState = { cached: null, inflight: null, generation: 0 };

export function invalidateSystemHealthCache(): void {
  healthCache.generation += 1;
  healthCache.cached = null;
}

/** What a client shows: status plus each check's status, and the reason of a
 * check that isn't ok. An ok check's reason is live detail ("6 waiting as
 * expected: … 7m") that moves on every run under load, so it is not a change;
 * nor are latency, `since` or checkedAt. A provider's state is: offline and
 * unconfigured servers report status ok. Nor is a ticking age in a failing
 * check's reason ("no ping for 137594s"): it moved on every run, so one silent
 * heartbeat re-sent the whole verdict each time (TASK-3921). */
export function verdictSignature(payload: SystemHealthPayload): string {
  const reason = (status: string, text: unknown) => {
    if (status === "ok") return null;
    return typeof text === "string" ? text.replace(/\b\d+(?:\.\d+)?\s?(?:s|min|m|h|d)\b/g, "#") : text ?? null;
  };
  return JSON.stringify([payload.status, payload.checks.map((c) => [c.slug, c.status, reason(c.status, c.reason), c.provider?.state ?? null,
    c.children?.map((k) => [k.name, k.status, reason(k.status, k.reason)])])]);
}

let lastVerdict: string | null = null;
let publishVerdict: (payload: SystemHealthPayload) => Promise<void> = publishHealthChanged;
let publishServices: (services: object) => Promise<void> = publishServicesChanged;
/** Test seams. */
export function setVerdictPublisher(fn: typeof publishVerdict | null, services: typeof publishServices | null = null): void {
  publishVerdict = fn ?? publishHealthChanged;
  publishServices = services ?? publishServicesChanged;
  lastVerdict = null;
  lastInventory = null;
}

/** TASK-2105 S4: tell open UIs when the verdict changes. TASK-3210: the
 * event carries the verdict itself, so they write it instead of refetching. */
function noteVerdict(payload: SystemHealthPayload): void {
  const signature = verdictSignature(payload);
  if (signature === lastVerdict) return;
  lastVerdict = signature;
  void publishVerdict(payload);
}

export async function getSystemHealth(
  { fresh = false, probe, run = runSystemHealth, now = Date.now }:
  { fresh?: boolean; probe?: string; run?: (opts?: { probe?: string }) => Promise<SystemHealthPayload>; now?: () => number } = {},
): Promise<{ payload: SystemHealthPayload; cached: boolean }> {
  const hit = healthCache.cached;
  if (!fresh && !probe && hit && now() - hit.at < SYSTEM_HEALTH_CACHE_MS) return { payload: hit.payload, cached: true };
  // A forced probe can't join a run that may have reused that check's result,
  // and can't overlap one either: the older run would finish later and put its
  // stale result back. It waits for the current run, then runs on its own.
  if (probe) while (healthCache.inflight) await healthCache.inflight.promise.catch(() => undefined);
  const generation = healthCache.generation;
  const pending = healthCache.inflight;
  if (!probe && pending && pending.generation === generation) {
    if (!fresh) return { payload: await pending.promise, cached: true };
    // The run may have read a check before the change that asked for this one:
    // repeat it once, shared by everyone who asks while it is still going.
    pending.repeat ??= pending.promise.catch(() => undefined).then(() => getSystemHealth({ fresh: true, run, now }));
    return pending.repeat;
  }
  const promise = probe ? run({ probe }) : run();
  healthCache.inflight = { generation, promise };
  try {
    const payload = await promise;
    if (healthCache.generation === generation) healthCache.cached = { at: now(), payload };
    noteVerdict(payload);
    return { payload, cached: false };
  } finally {
    if (healthCache.inflight?.promise === promise) healthCache.inflight = null;
  }
}

/**
 * An ops change-version move (container inventory, gates, ops jobs) reruns
 * the checks; open UIs hear about it only when the verdict moves (noteVerdict).
 * TASK-3177: publishing on every move made every window refetch health, TTS
 * and avatar status ~24 times a minute while idle. TASK-3210: when the
 * Services inventory moves, its rows go out on `services_changed`, so the
 * Services view updates without a refetch. app:resync repairs the rest.
 */
export async function refreshOnOpsChange(
  { run = () => getSystemHealth({ fresh: true }), inventory = () => new OpsHealthClient().servicesDetailed() }:
  { run?: () => Promise<{ payload: SystemHealthPayload }>; inventory?: () => Promise<OpsServiceDetails> } = {},
): Promise<void> {
  await run();
  // The Services view also shows instance counts and actions, which leave the
  // verdict alone (TASK-1184): send that inventory when it moves.
  // An unreadable inventory goes out too (the view clears its rows and
  // controls, as its failed GET did), once per outage; the first good read
  // after it always differs, so recovery to identical rows is sent as well.
  let view: object;
  let signature: string;
  try {
    const details = await inventory();
    view = opsServicesView(details);
    signature = inventorySignature(details);
  } catch (error) {
    view = { error: error instanceof Error ? error.message : "ops services unavailable" };
    signature = UNAVAILABLE_INVENTORY;
  }
  // No baseline yet (first change after boot) counts as moved: one extra
  // event beats swallowing a real first change the watcher never sampled.
  if (signature === lastInventory) return;
  lastInventory = signature;
  await publishServices(view);
}

let lastInventory: string | null = null;
const UNAVAILABLE_INVENTORY = "\u0000unavailable";
/** Everything the Services view renders: service ids, each instance's id,
 * name, state and health, and each action; observedAt times are not a change. */
export function inventorySignature(details: OpsServiceDetails): string {
  return JSON.stringify(details.services.map((s) => [s.id,
    s.instances.map((i) => [i.instanceId, i.name, i.state, i.health]),
    s.capabilities?.map((c) => [c.operation, c.action, c.args]) ?? null]));
}

const PROVIDER_SYNC_RETRY_MAX_MS = 5 * 60_000;
const PROVIDER_SYNC_RETRY_BASE_MS = 15_000;
/** Retry delay after consecutive provider row sync failures (15s, 30s, 60s…
 * up to 5 min); null after a success, since a provider connect now publishes
 * an llm-bawt health change that reruns the sync (TASK-2105 S3). */
export function nextProviderSyncDelayMs(consecutiveFailures: number): number | null {
  if (consecutiveFailures <= 0) return null;
  return Math.min(PROVIDER_SYNC_RETRY_BASE_MS * 2 ** (consecutiveFailures - 1), PROVIDER_SYNC_RETRY_MAX_MS);
}

/** llm-bawt's app health change version (TASK-2105 S3): provider credential
 * writes, connects, expiries, Ollama reachability flips and maintenance job
 * flips move it. Same long-poll contract as the ops change feed. */
export const llmHealthChanges: Pick<OpsHealthClient, "waitForChange"> = {
  async waitForChange(seen: number, signal?: AbortSignal): Promise<number> {
    const timeout = AbortSignal.timeout(35_000);
    const url = `${(await resolveLlmUrl()).replace(/\/+$/, "")}/v1/health/changes/${Math.max(0, Math.trunc(seen))}`;
    const response = await fetch(url, { cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (response.status !== 200) throw new Error(`llm-bawt health changes returned HTTP ${response.status}`);
    const body = (await response.json()) as { schemaVersion?: unknown; version?: unknown };
    if (body.schemaVersion !== 1 || typeof body.version !== "number" || !Number.isSafeInteger(body.version) || body.version < 0) {
      throw new Error("malformed llm-bawt health change");
    }
    return body.version;
  },
};
const OPS_WATCH_BACKOFF_BASE_MS = 1_000;
const OPS_WATCH_BACKOFF_MAX_MS = 30_000;
export function nextOpsWatchBackoffMs(consecutiveFailures: number): number {
  return Math.min(OPS_WATCH_BACKOFF_BASE_MS * 2 ** Math.max(0, consecutiveFailures - 1), OPS_WATCH_BACKOFF_MAX_MS);
}

/** Long-poll a health change version (ops by default; llm-bawt via
 * `llmHealthChanges`) and rerun checks when it changes (TASK-2105). Errors back off 1s→30s; the first answer only records the
 * baseline. Returns a stop function. */
export function watchOpsHealthChanges(
  { ops = new OpsHealthClient(), refresh = () => getSystemHealth({ fresh: true }), sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      t.unref?.();
      signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
    }), label = "ops" }:
  { ops?: Pick<OpsHealthClient, "waitForChange">; refresh?: () => Promise<unknown>; sleep?: (ms: number, signal: AbortSignal) => Promise<void>; label?: string } = {},
): { stop: () => void; done: Promise<void> } {
  const controller = new AbortController();
  const done = (async () => {
    let seen = 0;
    let failures = 0;
    while (!controller.signal.aborted) {
      try {
        const version = await ops.waitForChange(seen, controller.signal);
        const recovered = failures > 0;
        failures = 0;
        // After an outage the first answer is a fresh baseline that may hide a
        // change, so catch up once ops is reachable again.
        if (recovered || (seen !== 0 && version !== seen)) {
          await refresh().catch((error: unknown) => {
            console.warn("[systemHealth] change-driven run failed:", error instanceof Error ? error.message : error);
          });
        }
        seen = version;
      } catch (error) {
        if (controller.signal.aborted) break;
        failures += 1;
        // Lost the stream: the next answer may hide a change, so resync once it returns.
        seen = 0;
        if (failures === 1) console.warn(`[systemHealth] ${label} change watch failed:`, error instanceof Error ? error.message : error);
        await sleep(nextOpsWatchBackoffMs(failures), controller.signal);
      }
    }
  })();
  return { stop: () => controller.abort(), done };
}

let healthTimer: ReturnType<typeof setInterval> | null = null;
let stopOpsWatch: (() => void) | null = null;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
/** Start the server-side check loop (once per process); returns a stop function. */
export function startSystemHealthTimer(intervalMs = SYSTEM_HEALTH_INTERVAL_MS): () => void {
  if (!healthTimer) {
    let syncFailures = 0;
    // Provider row sync: at start and on every llm-bawt health change (a
    // connect publishes one). Timer only to retry a failure: 15s doubling.
    const sync = (): Promise<void> => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = null;
      return fetchProviderHealth().then(syncProviderChecks).then(() => {
        syncFailures = 0;
      }).catch((error: unknown) => {
        syncFailures += 1;
        console.warn("[systemHealth] provider check sync skipped:", error instanceof Error ? error.message : error);
      }).finally(() => {
        const delay = nextProviderSyncDelayMs(syncFailures);
        if (!healthTimer || delay === null) return;
        syncTimer = setTimeout(() => { void sync().then(() => getSystemHealth({ fresh: true })).catch(() => {}); }, delay);
        syncTimer.unref?.();
      });
    };
    // Timer: 60s reconciliation. Covers what has no event to push: llm-bawt's
    // time-based internal checks (queue/admission staleness), the voice
    // pipeline and dev-API HTTP probes, this DB, and any missed change.
    const tick = () => {
      void getSystemHealth({ fresh: true }).catch((error: unknown) => {
        console.warn("[systemHealth] scheduled run failed:", error instanceof Error ? error.message : error);
      });
    };
    healthTimer = setInterval(tick, intervalMs);
    healthTimer.unref?.();
    void sync().then(tick);
    const opsWatch = watchOpsHealthChanges({ refresh: refreshOnOpsChange }).stop;
    const llmWatch = watchOpsHealthChanges({
      ops: llmHealthChanges, label: "llm-bawt",
      refresh: () => sync().then(() => getSystemHealth({ fresh: true })),
    }).stop;
    stopOpsWatch = () => { opsWatch(); llmWatch(); };
  }
  return () => {
    if (healthTimer) clearInterval(healthTimer);
    healthTimer = null;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = null;
    stopOpsWatch?.();
    stopOpsWatch = null;
  };
}
