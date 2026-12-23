"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { toolsApi } from "@/app/tools/api";
import type { ModelEndpoint } from "@/app/tools/api-types";

/** The model background jobs (chat titles, summaries…) use unless a job has its own (TASK-3848). */
const SETTING_KEY = "maintenance_model";
const SETTINGS_KEY = ["runtime-settings", "global"] as const;
const ENDPOINTS_KEY = ["model-catalog", "endpoints", "scope", "jobs"] as const;

/** The saved form: the model, pinned to one connection. */
export function jobModelRef(endpoint: Pick<ModelEndpoint, "model_key" | "access_path_key">): string {
  return `${endpoint.model_key}@${endpoint.access_path_key}`;
}

/** The endpoint a saved ref names; a bare model name means its first connection that can run jobs. */
export function jobModelEndpoint(ref: string, endpoints: readonly ModelEndpoint[]): ModelEndpoint | undefined {
  const at = ref.lastIndexOf("@");
  const model = at < 0 ? ref : ref.slice(0, at);
  const path = at < 0 ? null : ref.slice(at + 1);
  return endpoints.find((endpoint) => endpoint.model_key === model && (path === null || endpoint.access_path_key === path));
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
  /** Endpoints background jobs can run on. */
  endpoints: ModelEndpoint[];
  saving: boolean;
  save: (endpoint: ModelEndpoint) => Promise<unknown>;
}

const NO_ENDPOINTS: ModelEndpoint[] = [];

/** The default model for background jobs, and how to change it. */
export function useJobModel(): JobModel {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => toolsApi.getRuntimeSettings("global"), staleTime: 10_000 });
  const list = useQuery({
    queryKey: ENDPOINTS_KEY,
    queryFn: () => toolsApi.getModelEndpoints({ harness: "background" }).then((data) => data.endpoints ?? []),
    staleTime: 30_000,
  });
  const { mutateAsync, isPending } = useMutation({
    mutationFn: (endpoint: ModelEndpoint) => toolsApi.setRuntimeSetting("global", SETTING_KEY, jobModelRef(endpoint)),
    onSuccess: () => qc.invalidateQueries({ queryKey: SETTINGS_KEY }),
  });
  const ready = Boolean(settings.data && list.data);
  const failed = settings.isError || list.isError;
  const checking = settings.isFetching || list.isFetching;
  const { refetch: refetchSettings } = settings;
  const { refetch: refetchList } = list;
  return useMemo(() => {
    const value = settings.data?.settings?.find((item) => item.key === SETTING_KEY)?.value;
    const ref = typeof value === "string" ? value : "";
    const endpoints = list.data ?? NO_ENDPOINTS;
    return {
      state: ready ? "ready" : failed ? "failed" : "loading",
      stale: ready && failed,
      checking,
      retry: () => { void refetchSettings(); void refetchList(); },
      ref,
      endpoint: ref ? jobModelEndpoint(ref, endpoints) : undefined,
      endpoints,
      saving: isPending,
      save: mutateAsync,
    };
  }, [settings.data, list.data, ready, failed, checking, refetchSettings, refetchList, isPending, mutateAsync]);
}
