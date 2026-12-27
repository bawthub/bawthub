/** First-party Compose projects for the service console (TASK-1169 S2d).
 *
 * These are the products' canonical project identifiers, not an operator's
 * deployment data. Tenants pass their own Compose project through TENANT_NAME;
 * a renamed checkout or additional project uses the explicit runtime setting.
 */
import type { OpsServiceDetails } from "./opsHealth";

const PROJECT_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export function opsServiceProjects(env: NodeJS.ProcessEnv = process.env): ReadonlySet<string> {
  // Compose passes an unset setting on as an empty string.
  const configured = env.BAWTHUB_DOCKER_PROJECTS;
  if (configured) {
    const projects = configured.split(",").map((part) => part.trim());
    if (projects.length === 0 || projects.some((part) => !PROJECT_RE.test(part))) {
      throw new Error("BAWTHUB_DOCKER_PROJECTS must list valid Compose project names");
    }
    return new Set(projects);
  }
  const own = env.TENANT_NAME ?? env.COMPOSE_PROJECT_NAME;
  if (own !== undefined) {
    if (!PROJECT_RE.test(own)) throw new Error("Compose project name is invalid");
    return new Set([own]);
  }
  // First-party default for the ordinary (non-tenant) two-repository install.
  return new Set(["bawthub", "llm-bawt"]);
}

/** What /api/system/ops/services returns, and what `services_changed` carries
 * (TASK-3210): one shape, so an event and a reload converge. */
export function opsServicesView(observation: OpsServiceDetails, projects: ReadonlySet<string> = opsServiceProjects()) {
  return {
    inventoryObservedAt: observation.inventoryObservedAt,
    catalogFresh: observation.catalogFresh,
    services: observation.services.filter((service) => projects.has(service.project)).map((service) => ({
      id: service.id,
      project: service.project,
      service: service.service,
      instances: service.instances.map(({ instanceId, state, health, startedAt, restartCount }) => ({
        instanceId, state, health, startedAt, restartCount,
      })),
      capabilities: service.capabilities,
    })),
  };
}
