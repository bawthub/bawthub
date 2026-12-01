/**
 * Docker & Unraid API routes — ported from src/app/api/docker/ and
 * src/app/api/unraid/.
 *
 * Route groups:
 *   Retired Docker console (410, never contacts the daemon):
 *     GET/POST /api/docker/containers
 *     POST     /api/docker/containers/:id/:action
 *
 *   Unraid:
 *     GET/POST/PATCH/DELETE /api/unraid/container-groups  — Prisma CRUD
 *     GET/POST/PATCH/DELETE /api/unraid/containers        — Docker API + Prisma
 *     GET  /api/unraid/overview                           — aggregated Unraid queries
 *
 *   Unraid is read-only (TASK-1662): every call goes through
 *   lib/unraidGraphql.ts, which runs only its fixed query table.
 */

import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { registerDockerContainerRoutes } from "./docker-containers";
import { registerUnraidContainerGroupRoutes } from "./unraid-container-groups";
import { registerUnraidContainerRoutes } from "./unraid-containers";
import { registerUnraidOverviewRoutes } from "./unraid-overview";

export const dockerUnraidRoutes = new Hono<AppEnv>();

// Registration order matches the pre-split file (TASK-1169).
registerDockerContainerRoutes(dockerUnraidRoutes);
registerUnraidContainerGroupRoutes(dockerUnraidRoutes);
registerUnraidContainerRoutes(dockerUnraidRoutes);
registerUnraidOverviewRoutes(dockerUnraidRoutes);
