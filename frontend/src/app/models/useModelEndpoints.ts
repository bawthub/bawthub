"use client";

import { type QueryClient, useQuery } from "@tanstack/react-query";

import { toolsApi } from "@/app/tools/api";
import type { ModelEndpoint } from "@/lib/api-types";

import { type EndpointScope, endpointQueryFilters, endpointScopeKey } from "./endpointOptions";

export function modelEndpointsQueryKey(scope: EndpointScope | null) {
  return ["model-catalog", "endpoints", "scope", endpointScopeKey(scope)] as const;
}

function fetchScope(scope: EndpointScope): Promise<ModelEndpoint[]> {
  return toolsApi.getModelEndpoints(endpointQueryFilters(scope)).then((data) => data.endpoints ?? []);
}

/** One runtime's endpoint list, as a query any hook can read. */
export function modelEndpointsQuery(scope: EndpointScope) {
  return { queryKey: modelEndpointsQueryKey(scope), queryFn: () => fetchScope(scope), staleTime: 30_000 };
}

/** The endpoints a bot runtime may pick from, each with its route's eligibility. */
export function useModelEndpoints(scope: EndpointScope | null) {
  return useQuery({
    queryKey: modelEndpointsQueryKey(scope),
    queryFn: () => fetchScope(scope as EndpointScope),
    enabled: scope !== null,
    staleTime: 30_000,
  });
}

/**
 * What a bot's quota fallback may run on. Same contract as the save: native
 * Claude Code harness compatibility, not the wider claude-code backend scope,
 * which includes proxy routes.
 */
export function useFallbackEndpoints(enabled: boolean) {
  return useQuery({
    queryKey: ["model-catalog", "endpoints", "harness", "claude-code"],
    queryFn: () => toolsApi.getModelEndpoints({ harness: "claude-code" }).then((data) => data.endpoints ?? []),
    enabled,
    staleTime: 30_000,
  });
}

/** Fetch (or reuse) a scope's list outside render, e.g. when a runtime changes. */
export function fetchModelEndpoints(queryClient: QueryClient, scope: EndpointScope): Promise<ModelEndpoint[]> {
  return queryClient.fetchQuery(modelEndpointsQuery(scope));
}
