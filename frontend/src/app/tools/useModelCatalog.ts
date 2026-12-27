import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { accessPathQualifier, providerDisplayName } from "@/app/models/modelProviders";
import { useOllamaPulls } from "@/app/models/ollamaPullsLive";
import { isOllamaAccess } from "@/app/models/modelProviders";
import { modelOptional } from "@/app/(app)/(dashboard)/tools/bots/_lib/modelRule";
import { claudeAccountLabel, type ProviderDescriptor } from "@/app/providers/useProviders";
import {
  toolsApi,
  type CatalogModel,
  type ModelAccessPath,
  type ModelEndpoint,
} from "@/app/tools/api";
import { prioritizePopulatedProviders } from "@/app/tools/modelCatalogPresentation";
import { accessLaneLabels } from "./ProviderAccessLanes";

const EMPTY_MODELS: CatalogModel[] = [];
const EMPTY_ACCESS_PATHS: ModelAccessPath[] = [];
const EMPTY_ENDPOINTS: ModelEndpoint[] = [];

/** The catalog as the page shows it: models, provider setups and routes, the bots on them, grouped by provider. */
export function useModelCatalog(accounts: ProviderDescriptor[]) {
  const modelsQuery = useQuery({
    queryKey: ["model-catalog", "models"],
    queryFn: () => toolsApi.getCatalogModels(),
  });
  const accessQuery = useQuery({
    queryKey: ["model-catalog", "access-paths"],
    queryFn: () => toolsApi.getModelAccessPaths(),
  });
  const endpointsQuery = useQuery({
    queryKey: ["model-catalog", "endpoints"],
    queryFn: () => toolsApi.getModelEndpoints(),
  });
  const botsQuery = useQuery({
    queryKey: ["bot-profiles", "model-usage"],
    queryFn: () => toolsApi.getAllBotProfiles(),
  });

  const models = modelsQuery.data?.models ?? EMPTY_MODELS;
  const accessPaths = accessQuery.data?.access_paths ?? EMPTY_ACCESS_PATHS;
  const endpoints = useMemo(() => (endpointsQuery.data?.endpoints ?? EMPTY_ENDPOINTS).map(endpoint => ({
    ...endpoint, accountLabel: claudeAccountLabel(endpoint.access_path_key, accounts),
  })), [endpointsQuery.data, accounts]);
  // An outside-agent identity with no model never runs, so it isn't listed (TASK-3185).
  const bots = useMemo(() => (botsQuery.data?.profiles ?? []).filter((bot) =>
    bot.endpoint_id != null || !modelOptional({ tags: bot.tags ?? [] })), [botsQuery.data]);
  const pending = modelsQuery.isLoading || accessQuery.isLoading || endpointsQuery.isLoading || botsQuery.isLoading;
  // A list that was never read: showing the rest would claim there are no models or bots.
  const queries = [modelsQuery, accessQuery, endpointsQuery, botsQuery];
  const failed = queries.filter((query) => query.error && !query.data);
  const loadError = failed[0]?.error ?? null;
  const retryLoad = () => { for (const query of failed) void query.refetch(); };

  const friendlyAccess = (key: string) => {
    const access = accessPaths.find((item) => item.key === key);
    return claudeAccountLabel(key, accounts) ?? (access ? accessPathQualifier(access) : key);
  };

  const providers = useMemo(() => {
    const accessByKey = new Map(accessPaths.map((access) => [access.key, access]));
    const modelByKey = new Map(models.map((model) => [model.key, model]));
    const groups = new Map<string, { models: Map<string, CatalogModel>; endpoints: ModelEndpoint[]; accessPaths: ModelAccessPath[] }>();
    for (const access of accessPaths) {
      const group = groups.get(access.vendor) ?? { models: new Map<string, CatalogModel>(), endpoints: [], accessPaths: [] };
      group.accessPaths.push(access);
      groups.set(access.vendor, group);
    }
    for (const endpoint of endpoints) {
      const model = modelByKey.get(endpoint.model_key);
      const providerKey = accessByKey.get(endpoint.access_path_key)?.vendor;
      if (!model || !providerKey) continue;
      const group = groups.get(providerKey) ?? { models: new Map<string, CatalogModel>(), endpoints: [] as ModelEndpoint[], accessPaths: [] };
      group.models.set(model.key, model);
      group.endpoints.push(endpoint);
      groups.set(providerKey, group);
    }
    for (const model of models) {
      if ([...groups.values()].some((group) => group.models.has(model.key))) continue;
      const group = groups.get(model.vendor) ?? { models: new Map<string, CatalogModel>(), endpoints: [] as ModelEndpoint[], accessPaths: [] };
      group.models.set(model.key, model);
      groups.set(model.vendor, group);
    }
    return prioritizePopulatedProviders([...groups.entries()]
      .map(([key, group]) => ({
        key,
        endpoints: group.endpoints,
        accessPaths: group.accessPaths,
        models: [...group.models.values()].sort((a, b) =>
          (a.display_name || a.key).localeCompare(b.display_name || b.key, undefined, {
            numeric: true,
            sensitivity: "base",
          }),
        ),
      })),
      (a, b) => providerDisplayName(a.key).localeCompare(providerDisplayName(b.key)),
    );
  }, [accessPaths, endpoints, models]);

  const pulls = useOllamaPulls(accessPaths.some(isOllamaAccess));
  const laneLabels = useMemo(() => accessLaneLabels(accessPaths, (key) => claudeAccountLabel(key, accounts)), [accessPaths, accounts]);

  return { models, accessPaths, endpoints, bots, pending, loadError, retryLoad, friendlyAccess, providers, pulls, laneLabels };
}
