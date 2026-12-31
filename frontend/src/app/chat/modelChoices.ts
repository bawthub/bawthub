import type { QueryClient } from "@tanstack/react-query";
import { endpointAssignment, endpointName, endpointScopeFor, groupEndpoints, isSelectable, visiblePickerEndpoints } from "@/app/models/endpointOptions";
import { fetchModelEndpoints } from "@/app/models/useModelEndpoints";
import { accountLabel, providersApi } from "@/app/providers/useProviders";
import { toolsApi } from "@/app/tools/api";
import type { ModelEndpoint } from "@/lib/api-types";
import type { ActionChoice } from "@/lib/appActionTypes";
import { BOTS_QUERY_KEY, type BotRecord } from "@/lib/useBots";

type ModelBot = Pick<BotRecord, "slug" | "agent_backend" | "endpoint_id">;

/** Save the model a bot runs on: its endpoint and that endpoint's harness. Null clears it. */
export async function saveBotModel(queryClient: QueryClient, bot: ModelBot, endpoint: ModelEndpoint | null): Promise<void> {
  await toolsApi.patchBotProfile(bot.slug, endpoint
    ? endpointAssignment(endpoint, endpointScopeFor(bot.agent_backend))
    : { default_model: null, endpoint_id: null });
  await queryClient.invalidateQueries({ queryKey: BOTS_QUERY_KEY });
}

/** The models of the model picker, in its order, for `/model`. */
export async function modelChoices(queryClient: QueryClient, bot: ModelBot): Promise<ActionChoice[] | string> {
  const [endpoints, providers] = await Promise.all([
    fetchModelEndpoints(queryClient, endpointScopeFor(bot.agent_backend)),
    // Only names the account beside a model.
    providersApi.list().catch(() => []),
  ]);
  const current = bot.endpoint_id ?? null;
  const choices = groupEndpoints(visiblePickerEndpoints(endpoints, current), "", (key) => accountLabel(key, providers))
    .flatMap((section) => section.endpoints.map((endpoint) => ({
      value: String(endpoint.id),
      label: endpointName(endpoint),
      aliases: [endpoint.model_key],
      detail: [section.label, section.account].filter(Boolean).join(" · "),
      current: endpoint.id === current,
      unavailable: isSelectable(endpoint) ? null : endpoint.eligibility?.reason ?? "Its provider isn't usable now.",
    })));
  return choices.length ? choices : "No models are set up for this bot.";
}

/** Switch to a picked model; returns its name. */
export async function setBotModel(queryClient: QueryClient, bot: ModelBot, value: string): Promise<string> {
  const endpoints = await fetchModelEndpoints(queryClient, endpointScopeFor(bot.agent_backend));
  const endpoint = endpoints.find((item) => String(item.id) === value);
  if (!endpoint) throw new Error("That model is no longer available.");
  await saveBotModel(queryClient, bot, endpoint);
  return endpointName(endpoint);
}
