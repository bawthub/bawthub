"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Gauge, Loader2 } from "lucide-react";
import React from "react";

import { toolsApi, type BotProfileDetail } from "@/app/tools/api";
import { useBotBySlug } from "@/lib/useBots";
import { Select } from "@/lib/ui";

type ReasoningEffort = "" | "low" | "medium" | "high" | "xhigh" | "max";

const EFFORT_OPTIONS: Array<{ value: ReasoningEffort; label: string }> = [
  { value: "", label: "Default" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "XHigh" },
  { value: "max", label: "Max" },
];

const VALID_EFFORTS = new Set<ReasoningEffort>(
  EFFORT_OPTIONS.map((option) => option.value),
);

function normalizeEffort(value: unknown): ReasoningEffort {
  if (typeof value !== "string") return "";
  const normalized = value.trim().toLowerCase() as ReasoningEffort;
  return VALID_EFFORTS.has(normalized) ? normalized : "";
}

/** Build the next agent_backend_config from a freshly fetched profile (never the
 * possibly-stale cache): PATCH replaces agent_backend_config as one JSON value,
 * so a cached copy would revert other edits made while chat was open. */
export async function buildNextEffortConfig(
  queryClient: QueryClient,
  botSlug: string,
  nextEffort: ReasoningEffort,
  fetchProfile: (slug: string) => Promise<BotProfileDetail> = toolsApi.getBotProfile,
): Promise<Record<string, unknown>> {
  const fresh = await queryClient.fetchQuery({
    queryKey: ["bot-profile", "reasoning-effort", botSlug],
    queryFn: () => fetchProfile(botSlug),
    staleTime: 0,
  });
  const nextConfig = { ...(fresh.agent_backend_config ?? {}) };
  if (nextEffort) nextConfig.effort = nextEffort;
  else delete nextConfig.effort;
  return nextConfig;
}

/** Per-bot Claude Agent SDK reasoning depth. Saving refetches the profile first
 * (see buildNextEffortConfig); the cached query only drives display. */
function ReasoningEffortControl({ botSlug }: { botSlug: string }): React.ReactElement | null {
  const { bot } = useBotBySlug(botSlug);
  const queryClient = useQueryClient();
  const isClaudeCode = (bot?.agent_backend ?? "").toLowerCase() === "claude-code";
  const queryKey = ["bot-profile", "reasoning-effort", botSlug] as const;
  const profileQuery = useQuery({
    queryKey,
    queryFn: () => toolsApi.getBotProfile(botSlug),
    enabled: isClaudeCode,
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
      window.dispatchEvent(new CustomEvent("app:bots-updated"));
    },
  });

  if (!isClaudeCode) return null;

  const profile = profileQuery.data;
  const backendConfig = { ...(profile?.agent_backend_config ?? {}) };
  const effort = normalizeEffort(backendConfig.effort);
  const caught = profileQuery.error ?? saveMutation.error;
  const error = caught instanceof Error ? caught.message : caught ? "Couldn't update reasoning effort" : null;

  const saveEffort = (nextEffort: ReasoningEffort) => {
    if (!profile || saveMutation.isPending || nextEffort === effort) return;
    void buildNextEffortConfig(queryClient, botSlug, nextEffort)
      .then((nextConfig) => saveMutation.mutate(nextConfig))
      .catch(() => { /* surfaced via profileQuery.error */ });
  };

  return (
    <div
      className="flex h-9 items-center gap-2 whitespace-nowrap border-t border-white/5 px-3"
      title={error ?? "Controls Claude Agent SDK thinking depth from the next message"}
    >
      <Gauge className={`h-3.5 w-3.5 flex-shrink-0 ${error ? "text-red-300" : "text-white/75"}`} />
      <span className="text-caption text-white/80">Effort</span>
      {profileQuery.isLoading ? (
        <Loader2 className="ml-auto h-4 w-4 animate-spin text-white/40" />
      ) : (
        <Select<ReasoningEffort>
          className="ml-auto w-[5.75rem]"
          value={effort}
          onChange={saveEffort}
          options={EFFORT_OPTIONS}
          size="sm"
          align="end"
          disabled={saveMutation.isPending || !profile}
          error={!!error}
          menuZIndex={1100}
          triggerClassName="!min-h-7 !h-7 bg-white/[0.04] py-0 text-caption"
        />
      )}
    </div>
  );
}

export default React.memo(ReasoningEffortControl);
