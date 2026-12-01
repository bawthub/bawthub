import { useQuery } from "@tanstack/react-query";
import { toolsApi } from "@/app/tools/api";
import { routingKey, routingModels, routingRequest, type RoutingConfig } from "./api";

export function useRoutingConfig(user: string) {
  return useQuery({
    queryKey: [...routingKey(user), "config"],
    queryFn: ({ signal }) => routingRequest<RoutingConfig>(user, "/config", { signal }),
    enabled: !!user, staleTime: 15000,
  });
}
export function routingModelQueryOptions(scope: "personal" | "schedule" = "personal") {
  return {
    queryKey: scope === "schedule" ? ["model-catalog", "endpoints", "routing", "schedule"] : ["model-catalog", "endpoints", "routing"],
    queryFn: async () => {
      if (scope !== "schedule") return toolsApi.getModelEndpoints();
      // The schedule executor requires explicit-thread isolation on the Claude
      // harness; native and proxy routes share that capability. Ask the catalog
      // for compatible routes instead of guessing from legacy endpoint types.
      const results = await Promise.all(["claude-code", "claude-proxy"].map((harness) => toolsApi.getModelEndpoints({ harness })));
      return { endpoints: [...new Map(results.flatMap((result) => result.endpoints).map((endpoint) => [endpoint.id, endpoint])).values()] };
    }, staleTime: 60000,
  };
}
export function useRoutingModels(scope: "personal" | "schedule" = "personal") {
  const query = useQuery(routingModelQueryOptions(scope));
  const models = routingModels(query.data?.endpoints ?? []);
  return { ...query, endpoints: query.data?.endpoints ?? [], models: scope === "schedule" ? models.map((model) => ({ ...model, type: "claude-code" })) : models };
}
