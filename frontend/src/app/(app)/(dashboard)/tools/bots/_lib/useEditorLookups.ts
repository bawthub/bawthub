import { useCallback, useEffect, useMemo, useState } from "react";
import { toolsApi, type ConfigSchemaResponse, type ModelEndpoint, type ModelsResponse } from "@/app/tools/api";
import { settingAppliesTo } from "@/app/tools/configSchema";
import { useBotColors } from "@/lib/bots/useBotColors";
import { type BotColorRecord } from "@/lib/botColorUtils";
import { proxyProviderPrefix } from "@/lib/agentHarness";
import { useBotVoiceList } from "./useBotVoiceList";

/** What both bot forms choose from: colours, voices, models, and which settings the bot's type has. */
export function useEditorLookups(botType: "chat" | "agent") {
  const colorMap = useBotColors();
  const [botColorOptions, setBotColorOptions] = useState<BotColorRecord[]>([]);
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [routeEndpoints, setRouteEndpoints] = useState<ModelEndpoint[]>([]);
  // What didn't load. Kept apart from the editor's `error`, which selecting a bot clears.
  const [loadNotices, setLoadNotices] = useState<string[]>([]);
  const addLoadNotice = useCallback((notice: string) => {
    setLoadNotices((current) => (current.includes(notice) ? current : [...current, notice]));
  }, []);
  const voices = useBotVoiceList(addLoadNotice);
  const [configSchema, setConfigSchema] = useState<ConfigSchemaResponse["settings"] | null>(null);

  // Typed setting registry (TASK-491/507) — the source of truth for which
  // controls apply to a given bot_type. Fetched once; drives applies_to gating
  // so we never render a switch the backend ignores for the selected bot.
  useEffect(() => {
    let cancelled = false;
    toolsApi
      .getConfigSchema()
      .then((res) => {
        if (!cancelled) setConfigSchema(res.settings);
      })
      .catch(() => {
        // Non-fatal: without the schema we fall back to showing the control.
        if (!cancelled) setConfigSchema(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    toolsApi.getModels().then(setModels).catch((err: unknown) => {
      addLoadNotice(`Couldn't load the models (${err instanceof Error ? err.message : "request failed"}).`);
    });
  }, [addLoadNotice]);

  useEffect(() => {
    fetch("/api/bot-colors")
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then((data) => setBotColorOptions(data.colors || []))
      .catch((err: unknown) => {
        const reason = err instanceof Error ? err.message : "request failed";
        addLoadNotice(`Couldn't load bot colours (${reason}).`);
      });
  }, [addLoadNotice]);

  // Whether a registry-declared setting applies to the selected bot's type.
  // Shared with chat's actions popover (settingAppliesTo).
  const settingApplies = useCallback(
    (key: string): boolean => settingAppliesTo(configSchema, key, botType),
    [configSchema, botType]
  );

  // Model picking lives in the shared <ModelSelect> (endpoint mode, inside
  // ConfigurationSection) so the bot editor, chat menu and setup wizard never
  // drift. The subagent model choices are the main route's endpoints.
  const modelsData = models?.data;
  const subagentModels = useMemo(() => {
    if (routeEndpoints.length === 0) return [];
    const modelsByAlias = new Map((modelsData ?? []).map((model) => [model.id, model]));
    return routeEndpoints.map((endpoint) => {
      const legacy = modelsByAlias.get(endpoint.model_key);
      const providerPrefix = proxyProviderPrefix(endpoint);
      const runtimeModel = providerPrefix && endpoint.upstream_model_id
        ? `${providerPrefix}/${endpoint.upstream_model_id}`
        : endpoint.upstream_model_id || legacy?.model_id || endpoint.model_key;
      return {
        ...legacy,
        id: runtimeModel,
        type: "claude-code",
        model_id: runtimeModel,
        description: endpoint.display_name || legacy?.description || null,
        provider_hint: endpoint.access_vendor,
      };
    });
  }, [modelsData, routeEndpoints]);

  return { colorMap, botColorOptions, voices, loadNotices, routeEndpoints, setRouteEndpoints, subagentModels, settingApplies };
}
