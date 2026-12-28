"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Gauge, Loader2 } from "lucide-react";
import React from "react";

import { endpointScopeFor } from "@/app/models/endpointOptions";
import { fetchModelEndpoints, useModelEndpoints } from "@/app/models/useModelEndpoints";
import { toolsApi, type BotProfileDetail } from "@/app/tools/api";
import { effortLevels, effortOptions, shownEffort } from "@/lib/reasoningEffort";
import { type BotRecord, useBotBySlug } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { Select } from "@/lib/ui";
import { emitAppEvent } from "@/lib/appEvents";

/** Build the next agent_backend_config from a freshly fetched profile (never the
 * possibly-stale cache): PATCH replaces agent_backend_config as one JSON value,
 * so a cached copy would revert other edits made while chat was open. */
export async function buildNextEffortConfig(
  queryClient: QueryClient,
  botSlug: string,
  nextEffort: string,
  fetchProfile: (slug: string) => Promise<BotProfileDetail> = toolsApi.getBotProfile,
): Promise<Record<string, unknown>> {
  const fresh = await queryClient.fetchQuery({
    queryKey: ["bot-profile", "reasoning-effort", botSlug],
    queryFn: () => fetchProfile(botSlug),
    staleTime: 0,
  });
  const nextConfig: Record<string, unknown> = { ...(fresh.agent_backend_config ?? {}) };
  if (nextEffort) nextConfig.effort = nextEffort;
  else delete nextConfig.effort;
  return nextConfig;
}

/** The same setting outside the menu (a bot changing its own on a call), or why there is none. */
export async function readEffort(queryClient: QueryClient, bot: Pick<BotRecord, "slug" | "agent_backend" | "endpoint_id"> | undefined, isAdmin: boolean) {
  if (!isAdmin) return "Only an admin can change it.";
  if (!bot) return "The bot's profile hasn't loaded.";
  const scope = endpointScopeFor(bot.agent_backend);
  const chat = scope.kind === "chat";
  if (!chat && scope.backend !== "claude-code") return "This kind of bot has no effort setting.";
  const endpoints = await fetchModelEndpoints(queryClient, scope);
  const levels = effortLevels(endpoints.find((endpoint) => endpoint.id === bot.endpoint_id), chat);
  if (!levels.length) return "The model in use has no effort levels.";
  const queryKey = ["bot-profile", "reasoning-effort", bot.slug];
  const profile = await queryClient.fetchQuery({ queryKey, queryFn: () => toolsApi.getBotProfile(bot.slug), staleTime: 0 });
  return {
    level: shownEffort(profile.agent_backend_config?.effort, levels),
    options: effortOptions(levels),
    save: async (level: string) => {
      const agent_backend_config = await buildNextEffortConfig(queryClient, bot.slug, level);
      queryClient.setQueryData(queryKey, await toolsApi.patchBotProfile(bot.slug, { agent_backend_config }));
      emitAppEvent("app:bots-updated");
    },
  };
}

/** How much a chat or Claude Code bot thinks, from the levels its model accepts.
 * Saving refetches the profile first (see buildNextEffortConfig); the cached
 * query only drives display. */
function ReasoningEffortControl({ botSlug }: { botSlug: string }): React.ReactElement | null {
  const { bot } = useBotBySlug(botSlug);
  const isAdmin = useIsAdmin();
  const queryClient = useQueryClient();
  const scope = endpointScopeFor(bot?.agent_backend);
  const chat = scope.kind === "chat";
  const offered = !!bot && isAdmin && (chat || scope.backend === "claude-code");
  const endpoints = useModelEndpoints(offered ? scope : null).data;
  const levels = effortLevels(endpoints?.find((endpoint) => endpoint.id === bot?.endpoint_id), chat);
  const visible = offered && levels.length > 0;
  const queryKey = ["bot-profile", "reasoning-effort", botSlug] as const;
  const profileQuery = useQuery({
    queryKey,
    queryFn: () => toolsApi.getBotProfile(botSlug),
    enabled: visible,
    staleTime: 60_000,
  });
  const saveMutation = useMutation({
    mutationFn: (nextConfig: Record<string, unknown>) =>
      toolsApi.patchBotProfile(botSlug, { agent_backend_config: nextConfig }),
    onMutate: async (nextConfig) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<BotProfileDetail>(queryKey);
      if (previous) {
        queryClient.setQueryData<BotProfileDetail>(queryKey, {
          ...previous,
          agent_backend_config: nextConfig,
        });
      }
      return { previous };
    },
    onError: (_error, _nextConfig, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
    },
    onSuccess: (profile) => {
      queryClient.setQueryData(queryKey, profile);
      emitAppEvent("app:bots-updated");
    },
  });

  if (!visible) return null;

  const profile = profileQuery.data;
  const effort = shownEffort(profile?.agent_backend_config?.effort, levels);
  const caught = profileQuery.error ?? saveMutation.error;
  const error = caught instanceof Error ? caught.message : caught ? "Couldn't update reasoning effort" : null;

  const saveEffort = (nextEffort: string) => {
    if (!profile || saveMutation.isPending || nextEffort === effort) return;
    void buildNextEffortConfig(queryClient, botSlug, nextEffort)
      .then((nextConfig) => saveMutation.mutate(nextConfig))
      .catch(() => { /* surfaced via profileQuery.error */ });
  };

  return (
    <div
      className="flex h-9 items-center gap-2 whitespace-nowrap border-t border-white/5 px-3"
      title={error ?? "How much the bot thinks before it answers, from the next message"}
    >
      <Gauge className={`h-3.5 w-3.5 flex-shrink-0 ${error ? "text-red-300" : "text-white/75"}`} />
      <span className="text-caption text-white/80">Effort</span>
      {profileQuery.isLoading ? (
        <Loader2 className="ml-auto h-4 w-4 animate-spin text-white/40" />
      ) : (
        <Select
          className="ml-auto w-[5.75rem]"
          value={effort}
          onChange={saveEffort}
          options={effortOptions(levels)}
          ariaLabel="Effort"
          size="sm"
          align="end"
          disabled={saveMutation.isPending || !profile}
          error={!!error}
          triggerClassName="!min-h-7 !h-7 bg-white/[0.04] py-0 text-caption"
        />
      )}
    </div>
  );
}

export default React.memo(ReasoningEffortControl);
