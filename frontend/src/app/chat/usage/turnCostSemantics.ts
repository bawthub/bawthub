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
