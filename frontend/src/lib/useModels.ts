"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import type { RouteEligibility } from "@/app/tools/api-types";

/** Per-1M-token USD rates (from /v1/models), optional. */
export interface ModelPricing {
  input?: number | null;
  output?: number | null;
  cache_read?: number | null;
  cache_write?: number | null;
}

/** A single model entry from llm-bawt `/v1/models` (OpenAI-compatible shape). */
export interface ModelRecord {
  id: string;
  object?: string;
  owned_by?: string;
  created?: number;
  /** Resolved catalog type — the compatibility axis (claude-code, openai, grok, gguf…). */
  type?: string | null;
  /** Upstream model id, e.g. "opus[1m]" or "xai/grok-4.5" (proxy-namespaced). */
  model_id?: string | null;
  description?: string | null;
  pricing?: ModelPricing | null;
  /** Normalized provider hint when the record is projected from an endpoint. */
  provider_hint?: string | null;
  /** Catalog endpoint this alias rides; absent for aliases with no endpoint. */
  endpoint_id?: number | null;
  /** Route (access path key) this alias rides. */
  access_path?: string | null;
  /** Whether a bot may be newly assigned to this alias's route. Absent: the server decides. */
  eligibility?: RouteEligibility | null;
  /** Bot runtimes (chat, claude-code, codex…) this route serves. Absent on older servers. */
  harnesses?: string[] | null;
}

const MODELS_QUERY_KEY = ["models"] as const;

export async function fetchModels(fetchImpl: typeof fetch = fetch): Promise<ModelRecord[]> {
  const res = await fetchImpl("/api/chat/proxy/v1/models");
  // Throw so React Query keeps the last good catalog and exposes `error`,
  // instead of caching an outage as an empty catalog for 5 minutes.
  if (!res.ok) throw new Error(`Model catalog unavailable (HTTP ${res.status})`);
  const payload = await res.json();
  return Array.isArray(payload?.data) ? (payload.data as ModelRecord[]) : [];
}

/**
 * React-Query cached hook for the model catalog.
 * - staleTime 5 min → one fetch shared across the model selectors on a page.
 * - Call `invalidateModels()` after registering/removing a model to refetch.
 */
export function useModels() {
  const qc = useQueryClient();

  const { data: models = [], isLoading, error } = useQuery<ModelRecord[]>({
    queryKey: MODELS_QUERY_KEY,
    queryFn: () => fetchModels(),
    staleTime: 5 * 60_000, // 5 min — catalog rarely changes
    gcTime: 10 * 60_000,
  });

  const invalidateModels = useCallback(
    () => qc.invalidateQueries({ queryKey: MODELS_QUERY_KEY }),
    [qc],
  );

  return { models, isLoading, error, invalidateModels };
}
