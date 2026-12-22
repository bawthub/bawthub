import type { ModelAccessPath } from "@/app/tools/api-types";

import { OLLAMA_AGENT_ACCESS, OLLAMA_CHAT_ACCESS } from "./modelProviders";

type RoutePath = Pick<ModelAccessPath, "key" | "vendor" | "eligibility">;

/**
 * Adding a model to either Ollama route adds it to both, so the dialog lists
 * the server once: on the asked-for route, else the chat one.
 */
export function oneRoutePerServer<T extends Pick<ModelAccessPath, "key">>(paths: readonly T[], askedFor?: string): T[] {
  const [keep, drop] = askedFor === OLLAMA_AGENT_ACCESS
    ? [OLLAMA_AGENT_ACCESS, OLLAMA_CHAT_ACCESS]
    : [OLLAMA_CHAT_ACCESS, OLLAMA_AGENT_ACCESS];
  return paths.some((path) => path.key === keep) ? paths.filter((path) => path.key !== drop) : [...paths];
}

/** The server's verdict decides; a row without one (older server) is not refused. */
export function isRouteEligible(path: Pick<ModelAccessPath, "eligibility">): boolean {
  return path.eligibility?.eligible !== false;
}

/** Setup needs a usable connection, not merely permission to prepare a catalog row. */
export function isRouteReady(path: Pick<ModelAccessPath, "eligibility" | "connection" | "engine_kind">): boolean {
  if (path.eligibility) return path.eligibility.eligible;
  return path.connection?.connected === true || Boolean(path.engine_kind);
}

/**
 * The route the Add model dialog may preselect: the only eligible one among
 * `paths`. Two eligible routes (API key and subscription both connected) need
 * an explicit choice, and an ineligible route is never a default. List order
 * is never read.
 */
export function defaultRoute<T extends Pick<ModelAccessPath, "eligibility">>(paths: readonly T[]): T | undefined {
  const eligible = paths.filter(isRouteEligible);
  return eligible.length === 1 ? eligible[0] : undefined;
}

/** The one provider with an eligible route, or undefined for zero or several. */
export function soleConnectedProvider(paths: readonly RoutePath[]): string | undefined {
  const vendors = new Set(paths.filter(isRouteEligible).map((path) => path.vendor));
  return vendors.size === 1 ? [...vendors][0] : undefined;
}

export interface ProviderHints {
  /** Exact connection chosen in setup; never substitute a disconnected route. */
  accessKey?: string;
  /** A caller's provider (a picked Models-page tile, the bot's current vendor). Always honored when it has routes. */
  provider?: string;
  /** A guess from the runtime alone (claude-code → Anthropic). Yields to a sole connected provider. */
  runtime?: string;
}

/**
 * The dialog's opening selection. A caller's provider hint opens that
 * provider when it has routes. A runtime-only hint does the same unless it has
 * no eligible route while exactly one other provider does; then that provider
 * opens instead. With no usable hint, the sole connected provider opens. A
 * route is preselected only under `defaultRoute`.
 */
export function initialRouteSelection(
  paths: readonly RoutePath[],
  hints: ProviderHints,
): { provider: string; accessKey: string } {
  const open = (vendor: string) => ({
    provider: vendor,
    accessKey: defaultRoute(paths.filter((path) => path.vendor === vendor))?.key ?? "",
  });
  const has = (vendor: string | undefined): vendor is string => Boolean(vendor) && paths.some((path) => path.vendor === vendor);
  const preferred = paths.find((path) => path.key === hints.accessKey);
  if (preferred) return { provider: preferred.vendor, accessKey: preferred.key };
  if (has(hints.provider)) return open(hints.provider);
  const sole = soleConnectedProvider(paths);
  if (has(hints.runtime)) {
    const runtimeConnected = paths.some((path) => path.vendor === hints.runtime && isRouteEligible(path));
    return open(!runtimeConnected && sole ? sole : hints.runtime);
  }
  return sole ? open(sole) : { provider: "", accessKey: "" };
}
