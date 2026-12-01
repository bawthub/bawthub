// Moving a bot to another model from the model library (TASK-1290). A drop
// names a model, not a route, so the bot's own runtime list decides which
// endpoint that means. Pure: the server's save gate stays the final judge.

import type { ModelEndpoint } from "@/app/tools/api-types";
import { isSelectable } from "@/lib/ui/endpointOptions";

export type DropPlan =
  /** The bot already runs this model. */
  | { kind: "same" }
  /** Exactly one usable route: save it. */
  | { kind: "save"; endpoint: ModelEndpoint }
  /** Several usable routes: the user picks one in the shared picker. */
  | { kind: "choose"; endpoints: ModelEndpoint[] }
  /** The runtime lists this model only on routes the server refuses. */
  | { kind: "refused"; reason: string | null }
  /** The bot's runtime can't run this model at all. */
  | { kind: "unavailable" };

/**
 * What dropping a bot on `modelKey` does, given the endpoints the bot's
 * runtime may pick from. Never picks between two usable routes, and never
 * falls back to a refused one.
 */
export function planBotDrop(
  currentEndpointId: number | null | undefined,
  modelKey: string,
  runtimeEndpoints: readonly ModelEndpoint[],
): DropPlan {
  const routes = runtimeEndpoints.filter((endpoint) => endpoint.model_key === modelKey);
  if (currentEndpointId != null && routes.some((endpoint) => endpoint.id === currentEndpointId)) return { kind: "same" };
  if (!routes.length) return { kind: "unavailable" };
  const usable = routes.filter(isSelectable);
  if (usable.length === 1) return { kind: "save", endpoint: usable[0] };
  if (usable.length > 1) return { kind: "choose", endpoints: usable };
  return { kind: "refused", reason: routes.find((endpoint) => endpoint.eligibility?.reason)?.eligibility?.reason ?? null };
}

/**
 * What dropping a bot on one route of a model does (TASK-1424). The user
 * named the endpoint, so there is nothing to choose and no sibling fallback.
 */
export function planRouteDrop(
  currentEndpointId: number | null | undefined,
  endpointId: number,
  runtimeEndpoints: readonly ModelEndpoint[],
): DropPlan {
  if (currentEndpointId === endpointId) return { kind: "same" };
  const endpoint = runtimeEndpoints.find((item) => item.id === endpointId);
  if (!endpoint) return { kind: "unavailable" };
  if (isSelectable(endpoint)) return { kind: "save", endpoint };
  return { kind: "refused", reason: endpoint.eligibility?.reason ?? null };
}
