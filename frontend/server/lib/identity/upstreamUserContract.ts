/**
 * Upstream user contract (TASK-1337) — where each llm-bawt route takes a user,
 * read from llm-bawt's own OpenAPI schema rather than a hand-kept list.
 *
 * For every (method, path template) it records the user carriers:
 *   - query params named `user` / `user_id`
 *   - path params named `user_id`
 *   - top-level JSON request-body properties named `user` / `user_id`
 *     (`$ref`, allOf/anyOf/oneOf resolved)
 *
 * The proxy binder uses this to check client-supplied users and to inject the
 * request's user only where the route declares a field, so strict
 * (`extra="forbid"`) bodies stay valid. Unknown routes fail closed.
 */

import { resolveLlmUrl } from "../llmUrl";

export const USER_FIELDS = ["user", "user_id"] as const;
export type UserField = (typeof USER_FIELDS)[number];

export interface RouteUserCarriers {
  method: string;
  template: string;
  query: UserField[];
  path: string[]; // path param names that carry the user
  body: UserField[];
  /** Index of each `{param}` segment in the template, for path checks. */
  paramSegments: Record<string, number>;
}

interface CompiledRoute extends RouteUserCarriers {
  regex: RegExp;
  literalSegments: number;
}

export class UpstreamContractUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UpstreamContractUnavailable";
  }
}

type Json = Record<string, unknown>;
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

function isObject(value: unknown): value is Json {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function schemaProperties(schema: unknown, components: Json, seen = new Set<string>()): Set<string> {
  const out = new Set<string>();
  if (!isObject(schema)) return out;
  const ref = schema.$ref;
  if (typeof ref === "string") {
    const name = ref.split("/").pop() ?? "";
    if (seen.has(name)) return out;
    seen.add(name);
    return schemaProperties(components[name], components, seen);
  }
  if (isObject(schema.properties)) for (const key of Object.keys(schema.properties)) out.add(key);
  for (const key of ["allOf", "anyOf", "oneOf"] as const) {
    const parts = schema[key];
    if (Array.isArray(parts)) for (const part of parts) for (const p of schemaProperties(part, components, seen)) out.add(p);
  }
  return out;
}

const pickUserFields = (names: Iterable<string>): UserField[] =>
  USER_FIELDS.filter((field) => new Set(names).has(field));

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileTemplate(template: string): { regex: RegExp; literalSegments: number; paramSegments: Record<string, number> } {
  const segments = template.split("/").slice(1);
  const paramSegments: Record<string, number> = {};
  let literalSegments = 0;
  const parts = segments.map((segment, index) => {
    const param = /^\{([^}]+)\}$/.exec(segment);
    if (param) {
      paramSegments[param[1].replace(/:path$/, "")] = index;
      return param[1].endsWith(":path") ? ".+" : "[^/]+";
    }
    literalSegments += 1;
    return escapeRegex(segment);
  });
  return { regex: new RegExp(`^/${parts.join("/")}$`), literalSegments, paramSegments };
}

/** Parse an OpenAPI document into per-route user carriers. Throws on a malformed document. */
export function parseUpstreamContract(doc: unknown): RouteUserCarriers[] {
  if (!isObject(doc) || !isObject(doc.paths)) throw new Error("openapi document has no paths");
  const components = isObject(doc.components) && isObject(doc.components.schemas) ? doc.components.schemas : {};
  const routes: RouteUserCarriers[] = [];
  for (const [template, ops] of Object.entries(doc.paths)) {
    if (!isObject(ops)) continue;
    const { paramSegments } = compileTemplate(template);
    for (const method of METHODS) {
      const op = ops[method];
      if (!isObject(op)) continue;
      const params = Array.isArray(op.parameters) ? op.parameters.filter(isObject) : [];
      const query = pickUserFields(params.filter((p) => p.in === "query").map((p) => String(p.name)));
      const path = params.filter((p) => p.in === "path" && p.name === "user_id").map((p) => String(p.name));
      const jsonSchema = isObject(op.requestBody) && isObject(op.requestBody.content)
        && isObject(op.requestBody.content["application/json"])
        ? op.requestBody.content["application/json"].schema : undefined;
      const body = jsonSchema ? pickUserFields(schemaProperties(jsonSchema, components)) : [];
      routes.push({ method: method.toUpperCase(), template, query, path, body, paramSegments });
    }
  }
  return routes;
}

export interface UpstreamContract {
  /** Carriers for a request, or null when no upstream route matches. */
  match(method: string, path: string): RouteUserCarriers | null;
  size: number;
}

export function buildContract(routes: RouteUserCarriers[]): UpstreamContract {
  const compiled: CompiledRoute[] = routes.map((route) => ({ ...route, ...compileTemplate(route.template) }));
  return {
    size: compiled.length,
    match(method, path) {
      const wanted = method === "HEAD" ? "GET" : method.toUpperCase();
      let best: CompiledRoute | null = null;
      for (const route of compiled) {
        if (route.method !== wanted || !route.regex.test(path)) continue;
        if (!best || route.literalSegments > best.literalSegments) best = route;
      }
      return best;
    },
  };
}

const REFRESH_INTERVAL_MS = 10_000;
/** A contract older than this is revalidated before use, matched route or not. */
export const CONTRACT_MAX_AGE_MS = 60_000;

export interface UpstreamContractSource {
  /**
   * Carriers for (method, path). The contract is revalidated once it is older
   * than CONTRACT_MAX_AGE_MS, so a carrier added to an existing upstream route
   * is enforced within that window. An unmatched route forces one reload
   * (≤1 per 10s, single-flight) before giving up. Throws
   * UpstreamContractUnavailable when no current contract can be loaded: an
   * expired contract is never trusted.
   */
  resolve(method: string, path: string): Promise<RouteUserCarriers | null>;
}

export function createContractSource(
  load: () => Promise<unknown>,
  now: () => number = Date.now,
): UpstreamContractSource {
  let contract: UpstreamContract | null = null;
  let loadedAt = -Infinity; // last successful load
  let attemptedAt = -Infinity; // last load attempt (miss throttle)
  let inflight: Promise<UpstreamContract> | null = null;

  const reload = (): Promise<UpstreamContract> => {
    inflight ??= (async () => {
      attemptedAt = now();
      const next = buildContract(parseUpstreamContract(await load()));
      contract = next;
      loadedAt = now();
      return next;
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  };

  return {
    async resolve(method, path) {
      if (!contract || now() - loadedAt >= CONTRACT_MAX_AGE_MS) {
        try {
          await reload();
        } catch (err) {
          throw new UpstreamContractUnavailable(err instanceof Error ? err.message : String(err));
        }
      }
      const hit = contract!.match(method, path);
      if (hit || now() - attemptedAt < REFRESH_INTERVAL_MS) return hit;
      try {
        return (await reload()).match(method, path);
      } catch {
        return null; // keep the last good contract; this route is still unknown
      }
    },
  };
}

async function loadOpenApi(): Promise<unknown> {
  const llmUrl = await resolveLlmUrl();
  const res = await fetch(`${llmUrl}/openapi.json`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`openapi.json returned HTTP ${res.status}`);
  return res.json();
}

export const upstreamContract: UpstreamContractSource = createContractSource(loadOpenApi);
