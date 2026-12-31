import type { TurnRouteSwitch } from "../messageTypes";

/** A number is not spend without the serving route's billing capability. */
export interface CostUsage {
  total_cost_usd?: number | null;
  cost_kind?: "billed" | "notional" | "none" | "unknown";
  cost_source?: string | null;
}

export function recordedTurnCost(usage: CostUsage, billingMode?: string | null) {
  const cost = usage.total_cost_usd;
  if (billingMode !== "metered" || (usage.cost_kind != null && usage.cost_kind !== "billed")
    || typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) {
    return { usd: null, estimated: false };
  }
  return {
    usd: cost,
    estimated: usage.cost_source === "catalog_pricing" || usage.cost_source === "model_pricing",
  };
}

/** Adds what the turn was charged before it moved to the bot's fallback account. `metered` says
 *  whether the account it finished on charges: a charge with no known price, on either account,
 *  leaves no total to show. */
export function withEarlierCost(
  cost: { usd: number | null; estimated: boolean }, routeSwitch: TurnRouteSwitch | null | undefined, metered: boolean,
) {
  const from = routeSwitch?.from;
  // Nothing was charged there, or it belongs to the refused turn, which shows it itself.
  if (!from || from.turn_id || from.access_path?.billing_mode !== "metered"
    || from.turn_request_totals?.requests === 0) return cost;
  const before = recordedTurnCost(from, "metered");
  if (before.usd === null || (metered && cost.usd === null)) return { usd: null, estimated: false };
  return { usd: before.usd + (cost.usd ?? 0), estimated: before.estimated || cost.estimated };
}
