"use client";

import { useQuery } from "@tanstack/react-query";
import { toolsApi } from "../../tools/api";
import { formatTokens } from "@/lib/format";

/**
 * Long-context pricing tier (TASK-923). Some providers bill a request at a
 * higher rate once its input passes a per-model token count. The catalog
 * serves the effective boundary as `pricing_threshold` (200,000 unless the
 * model overrides it; absent when the model turns the warning off). It is
 * display-only and independent of the context window and auto-compaction.
 */
export function exceedsPricingThreshold(
  contextTokens: number,
  threshold: number | null | undefined,
): boolean {
  return typeof threshold === "number" && threshold > 0 && contextTokens >= threshold;
}

export function pricingThresholdNote(threshold: number): string {
  return `At ${formatTokens(threshold)}+ tokens this model bills its long-context rate, which can reprice every token in the request, not just the excess`;
}

/**
 * Under the catalog editor's ["model-catalog"] prefix, so its post-save
 * invalidation refreshes mounted usage pills too.
 */
export const PRICING_THRESHOLDS_QUERY_KEY = ["model-catalog", "pricing-thresholds"] as const;

async function loadThresholds(): Promise<Map<string, number>> {
  const res = await toolsApi.getModels();
  const map = new Map<string, number>();
  for (const row of res.data) {
    if (typeof row.pricing_threshold === "number" && row.pricing_threshold > 0) {
      map.set(row.id, row.pricing_threshold);
    }
  }
  return map;
}

/** The threshold for the exact model that ran the turn; none when unknown. */
export function usePricingThreshold(model: string | null | undefined): number | null {
  const { data } = useQuery({
    queryKey: PRICING_THRESHOLDS_QUERY_KEY,
    queryFn: loadThresholds,
    enabled: !!model,
    staleTime: 10 * 60_000,
  });
  return model && data ? lookupPricingThreshold(data, model) : null;
}

/**
 * Turns report an endpoint-qualified id (`model@endpoint`) while the catalog
 * may list the bare model; prefer the exact id, then the bare one.
 */
export function lookupPricingThreshold(thresholds: Map<string, number>, model: string): number | null {
  const exact = thresholds.get(model);
  if (exact != null) return exact;
  const at = model.indexOf("@");
  return at > 0 ? thresholds.get(model.slice(0, at)) ?? null : null;
}
