// Endpoint (model × route) options for the shared model picker. Pure helpers:
// which catalog list a bot runtime may pick from, how rows group into routes,
// and what a pick writes. The server's route eligibility is the only judge of
// whether a route is usable; the UI never second-guesses it.

import type { ModelEndpoint, ModelHarness, RouteEligibility } from "@/lib/api-types";
import { type ModelProvider, providerForModel } from "@/lib/agentHarness";

import { accessPathDisplay, endpointVendor, connectionKey, isSameConnection, OLLAMA_CHAT_ACCESS, providerOrder, shownEligibility } from "./modelProviders";

/** Which endpoint list a bot runtime picks from. */
export type EndpointScope = { kind: "chat" } | { kind: "agent"; backend: string };

/**
 * The endpoint scope for a bot's `agent_backend`. Chat bots (`default`, empty
 * or `chat`) pick chat routes; bridge runtimes pick every route their bridge
 * runs.
 */
export function endpointScopeFor(agentBackend: string | null | undefined): EndpointScope {
  const backend = (agentBackend ?? "").trim().toLowerCase();
  if (!backend || backend === "default" || backend === "chat") return { kind: "chat" };
  return { kind: "agent", backend };
}

/** `getModelEndpoints` filters for a scope. */
export function endpointQueryFilters(scope: EndpointScope): { harness?: string; agentBackend?: string } {
  return scope.kind === "chat" ? { harness: "chat" } : { agentBackend: scope.backend };
}

/** Stable cache key for a scope's endpoint list. */
export function endpointScopeKey(scope: EndpointScope | null): string {
  if (!scope) return "none";
  return scope.kind === "chat" ? "chat" : `agent:${scope.backend}`;
}

/**
 * The harness a bot saves with when it picks this endpoint. Agent rows carry
 * it (the server resolves claude-code vs claude-proxy per route); a chat bot
 * always runs on the chat harness.
 */
export function harnessForPick(endpoint: Pick<ModelEndpoint, "harness">, scope: EndpointScope): string {
  if (endpoint.harness) return endpoint.harness;
  return scope.kind === "chat" ? "chat" : scope.backend;
}

/** The bot-profile fields a pick writes: the endpoint, its model and the runtime's harness. */
export function endpointAssignment(
  endpoint: Pick<ModelEndpoint, "id" | "model_key" | "harness">,
  scope: EndpointScope,
): { default_model: string; endpoint_id: number; harness: string } {
  return { default_model: endpoint.model_key, endpoint_id: endpoint.id, harness: harnessForPick(endpoint, scope) };
}

/**
 * Whether the picker offers this endpoint. Rows without an eligibility verdict
 * (older server) stay selectable; the save is still the gate.
 */
export function isSelectable(endpoint: { eligibility?: RouteEligibility | null }): boolean {
  return endpoint.eligibility?.eligible !== false;
}

/** Disconnected credentials do not clutter the picker. Keep the saved route
 * visible for recovery; broken/unknown/local routes retain their own status. */
export function visiblePickerEndpoints(endpoints: ModelEndpoint[], currentId: number | null): ModelEndpoint[] {
  return oneOllamaRoute(endpoints, currentId)
    .filter(endpoint => endpoint.id === currentId || endpoint.eligibility?.state !== "unconfigured");
}

/** Every route of the same model on the same connection: two on an Ollama server, chat route first, else one. */
export function connectionRoutes<T extends Pick<ModelEndpoint, "model_key" | "access_path_key">>(route: T, endpoints: readonly T[]): T[] {
  return endpoints
    .filter((item) => item.model_key === route.model_key && isSameConnection(item.access_path_key, route.access_path_key))
    .sort((a, b) => Number(b.access_path_key === OLLAMA_CHAT_ACCESS) - Number(a.access_path_key === OLLAMA_CHAT_ACCESS));
}

/** Lists an Ollama model's two routes once: the bot's current one, else the chat one. */
export function oneOllamaRoute(endpoints: readonly ModelEndpoint[], currentId: number | null = null): ModelEndpoint[] {
  return endpoints.filter((endpoint) => {
    const routes = connectionRoutes(endpoint, endpoints);
    return endpoint.id === (routes.find((route) => route.id === currentId) ?? routes[0]).id;
  });
}

/**
 * Keep a usable route, or remap the same model when the new scope has one
 * choice billed the same way: a subscription model never moves to an API key
 * by itself. `currentAuth` is the current route's auth_mechanism; unknown = no remap.
 */
export function endpointForRuntime(
  current: { endpoint_id: number | null; default_model: string },
  scopedEndpoints: ModelEndpoint[],
  currentAuth: string | null,
): ModelEndpoint | null {
  const selectable = scopedEndpoints.filter(isSelectable);
  const exact = selectable.find((endpoint) => endpoint.id === current.endpoint_id);
  if (exact || currentAuth === null) return exact ?? null;
  const isSubscription = (auth: string) => auth === "oauth";
  const sameModel = oneOllamaRoute(selectable, null)
    .filter((endpoint) => endpoint.model_key === current.default_model && isSubscription(endpoint.auth_mechanism) === isSubscription(currentAuth));
  return sameModel.length === 1 ? sameModel[0] : null;
}

/** The runtimes a bot can choose: bot-runtime harnesses, without proxy variants. */
export function runtimeHarnesses(harnesses: ModelHarness[]): ModelHarness[] {
  // `bot_runtime` absent (older server) counts as a bot runtime.
  return harnesses.filter((harness) => !harness.proxies && harness.bot_runtime !== false);
}

/** The `agent_backend` a bot of this runtime saves with. */
export function agentBackendForRuntime(runtime: string): string {
  return runtime === "chat" ? "default" : runtime;
}

/** The runtime a saved bot is on. */
export function runtimeForAgentBackend(agentBackend: string | null | undefined): string {
  const backend = (agentBackend ?? "").trim().toLowerCase();
  return !backend || backend === "default" ? "chat" : backend;
}

const RUNTIME_LABELS: Record<string, string> = {
  chat: "Chat",
  "claude-code": "Claude Code",
  codex: "Codex",
};

export function runtimeLabel(runtime: string): string {
  return RUNTIME_LABELS[runtime] ?? runtime;
}

export interface RouteDescriptor {
  provider: ModelProvider;
  /** "Anthropic · Subscription", "OpenRouter · Messages API". */
  label: string;
}

export function routeDescriptor(
  endpoint: Pick<ModelEndpoint, "access_path_key" | "access_vendor" | "protocol" | "auth_mechanism" | "engine_kind" | "upstream_model_id" | "model_key">,
): RouteDescriptor {
  const vendor = endpointVendor(endpoint);
  return {
    provider: providerForModel({ provider_hint: vendor }),
    label: accessPathDisplay({
      key: endpoint.access_path_key,
      vendor,
      protocol: endpoint.protocol,
      auth_mechanism: endpoint.auth_mechanism,
      engine_kind: endpoint.engine_kind,
    }),
  };
}

/** One route's endpoints, as a picker section. Ollama's cloud models get their own beside its local ones. */
export interface EndpointSection extends RouteDescriptor {
  key: string;
  /** Which account this route signs in as ("Claude account 2"), when known. */
  account?: string;
  accessPathKey: string;
  eligibility: RouteEligibility | null;
  selectable: boolean;
  endpoints: ModelEndpoint[];
}

export function endpointName(endpoint: Pick<ModelEndpoint, "display_name" | "model_key">): string {
  return endpoint.display_name || endpoint.model_key;
}

function matches(endpoint: ModelEndpoint, label: string, needle: string): boolean {
  return [endpoint.model_key, endpoint.display_name, endpoint.upstream_model_id, label]
    .some((field) => (field ?? "").toLowerCase().includes(needle));
}

/**
 * Group endpoints into one section per route and shown vendor. Usable routes come first, then
 * provider order, then route label; rows sort by name. A search query keeps
 * rows whose model or route matches it.
 */
export function groupEndpoints(
  endpoints: ModelEndpoint[],
  query = "",
  accountLabel: (accessPathKey: string) => string | undefined = () => undefined,
): EndpointSection[] {
  const needle = query.trim().toLowerCase();
  const sections = new Map<string, EndpointSection>();
  for (const endpoint of endpoints) {
    const vendor = endpointVendor(endpoint);
    const key = vendor === endpoint.access_vendor ? connectionKey(endpoint.access_path_key) : `${connectionKey(endpoint.access_path_key)}:${vendor}`;
    let section = sections.get(key);
    if (!section) {
      section = {
        key,
        ...routeDescriptor(endpoint),
        account: accountLabel(endpoint.access_path_key),
        accessPathKey: endpoint.access_path_key,
        eligibility: shownEligibility(endpoint.eligibility, vendor),
        selectable: isSelectable(endpoint),
        endpoints: [],
      };
      sections.set(key, section);
    }
    if (!needle || matches(endpoint, `${section.label} ${section.account ?? ""}`, needle)) section.endpoints.push(endpoint);
  }
  return Array.from(sections.values())
    .filter((section) => section.endpoints.length > 0)
    .map((section) => ({
      ...section,
      endpoints: [...section.endpoints].sort((a, b) => endpointName(a).localeCompare(endpointName(b))),
    }))
    .sort((a, b) =>
      Number(b.selectable) - Number(a.selectable)
      || providerOrder(a.provider) - providerOrder(b.provider)
      || a.label.localeCompare(b.label)
      || (a.account ?? "").localeCompare(b.account ?? ""),
    );
}
