"use client";

import { useQuery } from "@tanstack/react-query";
import type { Message } from "./useChatStore";
import { toolsApi, type ModelPricing } from "../tools/api";
import { accessPathKey, useTurnProvider } from "./usage/turnProvider";
import { recordedTurnCost, withEarlierCost } from "./usage/turnCostSemantics";

type Usage = NonNullable<Message["tokenUsage"]>;

export interface TurnCost {
  /** USD cost for a metered turn, or null when unpriced/non-metered/unknown. */
  usd: number | null;
  /** Whether computed from catalog prices rather than reported by the SDK.
   *  SDK-reported amounts are not necessarily actual provider charges. */
  estimated: boolean;
}

async function loadPricingMap(): Promise<Map<string, ModelPricing>> {
  const res = await toolsApi.getModels();
  const map = new Map<string, ModelPricing>();
  for (const row of res.data) if (row.pricing) map.set(row.id, row.pricing);
  return map;
}

/**
 * Estimate turn cost from per-1M-token rates. Cache-read / cache-write fall
 * back to the input rate when their own rate isn't set. Returns null when
 * there are no usable rates.
 */
export function computeCost(u: Usage, p: ModelPricing | null | undefined): number | null {
  if (!p) return null;
  const inRate = p.input ?? 0;
  const outRate = p.output ?? 0;
  const crRate = p.cache_read ?? inRate;
  const cwRate = p.cache_write ?? inRate;
  const cost =
    (u.input_tokens * inRate +
      u.cache_read_tokens * crRate +
      u.cache_creation_tokens * cwRate +
      u.output_tokens * outRate) /
    1_000_000;
  return cost > 0 ? cost : null;
}

/** USD label, always rounded to 2 decimal places (cents). */
export function fmtCost(c: number): string {
  return `$${c.toFixed(2)}`;
}

/**
 * Only explicitly metered routes may show dollars. Subscription SDK totals
 * can be API-price equivalents, not charges; suppress those AND estimates.
 * Frozen billing facts win, with same-route catalog fallback for older turns.
 * Unknown routes stay unpriced rather than guessing from auth or the bot's
 * current model. Shared queries bound catalog requests across a transcript.
 */
export function useTurnCost(
  usage: Usage,
  _botId: string | null,
  perTurnModel?: string | null,
): TurnCost {
  const provider = useTurnProvider(perTurnModel, usage.access_path);
  const metered = provider?.billingMode === "metered";
  const allowed = usage.cost_kind == null || usage.cost_kind === "billed";
  const reported = usage.total_cost_usd ?? null;
  const pricedModel = perTurnModel && accessPathKey(perTurnModel) === provider?.key ? perTurnModel : null;
  const { data: prices } = useQuery({
    queryKey: ["turn-cost", "model-prices"],
    queryFn: loadPricingMap,
    enabled: metered && allowed && reported == null && !!pricedModel,
    staleTime: 10 * 60_000,
  });
  const total = (cost: TurnCost) => withEarlierCost(cost, usage.route_switch, metered);
  if (!metered || !allowed) return total({ usd: null, estimated: false });
  if (reported != null) return total(recordedTurnCost(usage, provider?.billingMode));
  // Compute from this render's own model/tokens; no stale previous estimate.
  const estimate = pricedModel ? computeCost(usage, prices?.get(pricedModel)) : null;
  return total({ usd: estimate, estimated: estimate != null });
}
