"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { toolsApi } from "@/app/tools/api";
import type { ModelEndpoint } from "@/lib/api-types";
import { endpointRef } from "@/app/tools/routing/api";
import { GLOBAL_SETTINGS, patchRuntimeSetting, runtimeSetting, runtimeSettingsKey, saveRuntimeSetting, useRuntimeSettings } from "@/app/tools/runtimeSettings";
import type { RuntimeSettingsResponse } from "@/lib/api-types";

/** The model background jobs (chat titles, summaries…) use unless a job has its own (TASK-3848). */
const SETTING_KEY = "maintenance_model";
/** True once a person saved that model; BawtHub picks one itself while it is empty. */
const CHOSEN_KEY = `${SETTING_KEY}.chosen`;
const ENDPOINTS_KEY = ["model-catalog", "endpoints", "scope", "jobs"] as const;

/** The endpoint a saved ref names; a bare model name means its first connection that can run jobs. */
export function jobModelEndpoint(ref: string, endpoints: readonly ModelEndpoint[]): ModelEndpoint | undefined {
  const at = ref.lastIndexOf("@");
  const model = at < 0 ? ref : ref.slice(0, at);
  const path = at < 0 ? null : ref.slice(at + 1);
  return endpoints.find((endpoint) => endpoint.model_key === model && (path === null || endpoint.access_path_key === path));
}

/** Shown before any job model is picked: what an online one receives. */
export const JOB_MODEL_NOTE = "Choosing an online model, even the current one, can send chats from every bot to its provider, including private bots and bots that run locally.";

/** Whose chats the job model gets. Picking it yourself, even the same one again, covers every bot (TASK-4773). */
export function jobModelReach(settings: Pick<RuntimeSettingsResponse, "settings"> | undefined): string | undefined {
  if (!runtimeSetting(settings, SETTING_KEY)) return undefined;
  return runtimeSetting(settings, CHOSEN_KEY) === true
    ? "You chose this default. It can receive chats from every bot, including private bots and bots that run locally."
    : "Automatic choice. Local bots' jobs stay local. Private bots' jobs stay with their existing provider.";
}

type JobRoute = Pick<ModelEndpoint, "model_key" | "access_path_key">;

/** Read the job model again after the server may have picked one, such as when a key is added. */
export async function refreshJobModel(client: QueryClient): Promise<void> {
  await Promise.all([
    client.invalidateQueries({ queryKey: runtimeSettingsKey(GLOBAL_SETTINGS) }),
    client.invalidateQueries({ queryKey: ENDPOINTS_KEY }),
  ]);
}

/** Save the default job model as the user's own choice, as the server records it. */
export async function saveJobModel(client: QueryClient, endpoint: JobRoute): Promise<void> {
  await saveRuntimeSetting(client, GLOBAL_SETTINGS, SETTING_KEY, endpointRef(endpoint));
  patchRuntimeSetting(client, GLOBAL_SETTINGS, CHOSEN_KEY, true);
}

type Route = Pick<ModelEndpoint, "model_key" | "access_vendor">;

/**
 * A provider can serve one model over several connections (Ollama has two), and
 * bots and jobs may use different ones, so they match on model and provider.
 */
const sameModel = (a: Route, b: Route) => a.model_key === b.model_key && a.access_vendor === b.access_vendor;

/**
 * What to add to a "moved" notice when the last bot leaves the model background
 * jobs use, so the jobs aren't left behind unseen. Changing only the connection
 * isn't leaving. When the job model was never read, or its refresh failed, the
 * note says it couldn't check instead.
 */
export function jobsLeftBehindNote({ jobs, bot, to, bots, endpoints }: {
  jobs: Pick<JobModel, "state" | "stale" | "endpoint">;
  bot: { slug: string; endpoint_id?: number | null };
  to: Route;
  bots: readonly { slug: string; endpoint_id?: number | null }[];
  endpoints: readonly ModelEndpoint[];
}): string | undefined {
  const byId = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const from = bot.endpoint_id == null ? undefined : byId.get(bot.endpoint_id);
  if (!from || sameModel(from, to)) return undefined;
  const stillUsed = bots.some((other) => {
    const endpoint = other.slug === bot.slug || other.endpoint_id == null ? undefined : byId.get(other.endpoint_id);
    return endpoint !== undefined && sameModel(endpoint, from);
  });
  if (stillUsed) return undefined;
  const name = from.display_name || from.model_key;
  if (jobs.state !== "ready" || jobs.stale) return `Couldn't check whether background jobs still use ${name}. See Background jobs under Who runs what.`;
  if (!jobs.endpoint || !sameModel(jobs.endpoint, from)) return undefined;
  return `Background jobs still use ${name}. To move them too, click Background jobs under Who runs what.`;
}

export interface JobModel {
  /** "failed" means it was never read; a failed refresh keeps "ready" and sets `stale`. */
  state: "loading" | "failed" | "ready";
  /** The last refresh failed, so this may be out of date. */
  stale: boolean;
  /** A read is running. */
  checking: boolean;
  retry: () => void;
  /** The saved setting; empty when none is set. */
  ref: string;
  /** The endpoint it names; undefined when unset or no longer in the library. */
  endpoint: ModelEndpoint | undefined;
  /** Whose chats it gets; undefined when unset. */
  reach: string | undefined;
  /** Endpoints background jobs can run on. */
  endpoints: ModelEndpoint[];
  saving: boolean;
  save: (endpoint: JobRoute) => Promise<unknown>;
}

const NO_ENDPOINTS: ModelEndpoint[] = [];

/** The model connections background jobs can run on; with `job`, only those that can do that one. */
export function useJobEndpoints(job?: "narrator") {
  return useQuery({
    queryKey: job ? [...ENDPOINTS_KEY, job] : ENDPOINTS_KEY,
    queryFn: () => toolsApi.getModelEndpoints({ harness: "background", job }).then((data) => data.endpoints ?? []),
    staleTime: 30_000,
  });
}

/** The default model for background jobs, and how to change it. */
export function useJobModel(): JobModel {
  const qc = useQueryClient();
  const settings = useRuntimeSettings(GLOBAL_SETTINGS);
  const list = useJobEndpoints();
  const { mutateAsync, isPending } = useMutation({
    mutationFn: (endpoint: JobRoute) => saveJobModel(qc, endpoint),
  });
  const ready = Boolean(settings.data && list.data);
  const failed = settings.isError || list.isError;
  const checking = settings.isFetching || list.isFetching;
  const { refetch: refetchSettings } = settings;
  const { refetch: refetchList } = list;
  return useMemo(() => {
    const value = runtimeSetting(settings.data, SETTING_KEY);
    const ref = typeof value === "string" ? value : "";
    const endpoints = list.data ?? NO_ENDPOINTS;
    return {
      state: ready ? "ready" : failed ? "failed" : "loading",
      stale: ready && failed,
      checking,
      retry: () => { void refetchSettings(); void refetchList(); },
      ref,
      endpoint: ref ? jobModelEndpoint(ref, endpoints) : undefined,
      reach: jobModelReach(settings.data),
      endpoints,
      saving: isPending,
      save: mutateAsync,
    };
  }, [settings.data, list.data, ready, failed, checking, refetchSettings, refetchList, isPending, mutateAsync]);
}
