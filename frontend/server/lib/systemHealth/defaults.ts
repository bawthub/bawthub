/** The health checks each install ships with. Data only: no database, no clock. */
import type { HealthCheckConfig, HealthCheckDefinition, HealthCheckInput } from "@/lib/systemHealth";

export type Seed = Omit<HealthCheckInput, "position" | "enabled" | "config"> & { config?: HealthCheckConfig };

export const docker = (slug: string, name: string, group: string, target: string, critical = true): Seed =>
  ({ slug, name, group, kind: "docker", target, critical });
const http = (slug: string, name: string, group: string, target: string, critical = true): Seed =>
  ({ slug, name, group, kind: "http", target, critical });

/**
 * The product's own Compose services (TASK-1169 S2b). Each row names the
 * service id the default now targets and the container name a past release
 * seeded, so an untouched legacy default can be recognised and upgraded.
 */
export const SERVICE_SEEDS: [slug: string, name: string, group: string, service: string, legacyContainer: string, critical?: boolean][] = [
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
export const serviceSeed = new Map(SERVICE_SEEDS.map(([slug, name, group, target, , critical = true]): [string, Seed] =>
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

export function tenantProject(env: NodeJS.ProcessEnv): string | null {
  const project = env.TENANT_NAME;
  return project && PROJECT_RE.test(project) ? project : null;
}

/** The defaults for this install: a tenant's own set, else the two-project host set. */
export function defaultHealthChecks(env: NodeJS.ProcessEnv = process.env): Seed[] {
  const project = tenantProject(env);
  return project ? tenantDefaultHealthChecks(project) : DEFAULT_HEALTH_CHECKS;
}

export function seedRows(seeds: Seed[]) {
  return seeds.map((seed, position) => ({ ...seed, config: seed.config ?? {}, position }));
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

export function defaultDefinitions(): HealthCheckDefinition[] {
  return seedRows(defaultHealthChecks()).map((row) => ({ ...row, id: "", enabled: true }));
}
