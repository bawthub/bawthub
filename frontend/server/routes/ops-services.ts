import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { OpsHealthClient, type OpsServiceDetails } from "../lib/opsHealth";
import { opsServiceProjects } from "../lib/opsServiceProjects";

/** Read-only first-party service view. Never calls Docker or legacy container CRUD. */
export function createOpsServiceRoutes(
  load: () => Promise<OpsServiceDetails> = () => new OpsHealthClient().servicesDetailed(),
  allowed: () => ReadonlySet<string> = opsServiceProjects,
) {
  const routes = new Hono<AppEnv>();
  routes.get("/api/system/ops/services", async (c) => {
    try {
      const projects = allowed();
      const observation = await load();
      return c.json({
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
      });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "ops services unavailable" }, 503);
    }
  });
  return routes;
}

export const opsServiceRoutes = createOpsServiceRoutes();
