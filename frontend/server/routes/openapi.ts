/**
 * GET /api/openapi.json (TASK-3418): the live /api route table as minimal
 * OpenAPI 3, so `bh api endpoints --api hub` lists what this server serves
 * without anyone maintaining a list. Built from the Hono app's own route
 * table at request time: methods and paths only (path params named), no
 * request or response schemas. Auth is whatever /api/* already requires.
 */

import { Hono } from "hono";

export interface RouteEntry {
  method: string;
  path: string;
}

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/** `/api/tasks/:id{[0-9]+}/x` -> `/api/tasks/{id}/x`; `*` stays `*`. */
export function openApiPath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)(\{[^}]*\})?\??/g, "{$1}");
}

export function buildOpenApi(routes: readonly RouteEntry[], version = "live"): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { method, path } of routes) {
    const verb = method.toUpperCase();
    if (!METHODS.has(verb)) continue; // ALL = middleware, not an endpoint
    if (path !== "/api" && !path.startsWith("/api/")) continue;
    const key = openApiPath(path);
    const item = (paths[key] ??= {});
    if (item[verb.toLowerCase()]) continue;
    const parameters = [...key.matchAll(/\{([^}]+)\}/g)].map(([, name]) => ({
      name, in: "path", required: true, schema: { type: "string" },
    }));
    item[verb.toLowerCase()] = parameters.length ? { parameters, responses: {} } : { responses: {} };
  }
  const sorted = Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b)));
  return { openapi: "3.0.3", info: { title: "BawtHub API", version }, paths: sorted };
}

/** `routes` is read on every request, so routes added later are included. */
export function createOpenApiRoutes(routes: () => readonly RouteEntry[]) {
  const app = new Hono();
  app.get("/api/openapi.json", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(buildOpenApi(routes()));
  });
  return app;
}
