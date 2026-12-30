import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import { onAppEvent } from "@/lib/appEvents";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { api } from "@/lib/opsApi";

export type SearchDepth = "deep" | "quick";
export type XMode = "off" | "asked" | "news";

/** One place a search can look. The server lists them, so a new one needs nothing here. */
export interface SearchSource {
  id: string;
  label: string;
  description: string;
  needs_key: boolean;
  paid: boolean;
  connected: boolean;
  enabled: boolean;
  /** How its last search went; null before the first. */
  working: boolean | null;
  last_error: string | null;
  last_checked_at: string | null;
}

export interface SearchSettings {
  default_depth: SearchDepth;
  x_mode: XMode;
  /** Empty follows the utility model. */
  sort_model: string;
  sort_model_in_use: string | null;
  providers: SearchSource[];
}

export interface SearchChange {
  default_depth?: SearchDepth;
  x_mode?: XMode;
  sort_model?: string;
  sources?: Record<string, boolean>;
}

/** Its choice is when to run, not on or off, because every search is billed. */
export const usesMode = (source: Pick<SearchSource, "id">) => source.id === "x";
/** Answers when nothing else can, even while switched off. */
export const isStandIn = (source: Pick<SearchSource, "id">) => source.id === "duckduckgo";

export function keyRejected(source: Pick<SearchSource, "connected" | "last_error">): boolean {
  return source.connected
    && /rejected the (api key|bearer token)|authentication failed \(HTTP 40[13]\)|InvalidAPIKey/i.test(source.last_error ?? "");
}

/** The settings as they will be once `change` is saved. */
export function withChange(settings: SearchSettings, change: SearchChange): SearchSettings {
  const { sources = {}, ...rest } = change;
  return {
    ...settings,
    ...rest,
    providers: settings.providers.map((source) => usesMode(source)
      ? { ...source, enabled: (change.x_mode ?? settings.x_mode) !== "off" }
      : { ...source, enabled: sources[source.id] ?? source.enabled }),
  };
}

const names = (sources: SearchSource[]) => new Intl.ListFormat("en").format(sources.map((source) => source.label));

/** The line under the title: what searches can use now, and what is wrong. */
export function searchHealth({ providers }: SearchSettings): { text: string; warn: boolean } {
  const ready = providers.filter((source) => !usesMode(source) && source.enabled && source.connected && source.working !== false);
  const rejected = providers.filter((source) => source.enabled && keyRejected(source));
  const said: string[] = [];
  if (rejected.length) said.push(`${names(rejected)} rejected ${rejected.length > 1 ? "their keys" : "its key"}.`);
  if (!providers.some((source) => source.needs_key && source.connected)) said.push("No keys connected.");
  const standIn = providers.find(isStandIn);
  if (ready.length) said.push(`Available for search: ${names(ready)}.`);
  else if (standIn && standIn.working !== false) said.push(`No other source is available. ${standIn.label} will still answer.`);
  else said.push("No source is working right now.");
  return { text: said.join(" "), warn: rejected.length > 0 || ready.length === 0 };
}

const KEY = ["search-settings"] as const;

/** The settings, and saving one change at a time in the order they were made. */
export function useSearchSettings() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: () => api<SearchSettings>("/search/settings", failureShownByCaller()), refetchOnMount: "always" });
  useLiveRefresh(() => { void query.refetch(); }, {});
  // Shown at once and dropped when the server answers, so a refused change goes back by itself.
  const [pending, setPending] = useState<SearchChange[]>([]);
  // The mutation itself only remembers the newest change; an earlier one queued ahead of it can be refused too.
  const [failure, setFailure] = useState<Error | null>(null);
  /** A read that started before a write must not land after it. */
  const store = useCallback(async (update: (now: SearchSettings | undefined) => SearchSettings | undefined) => {
    await qc.cancelQueries({ queryKey: KEY });
    qc.setQueryData<SearchSettings>(KEY, update);
  }, [qc]);
  // Saved or tested in any window: the event carries all of the settings.
  useEffect(() => onAppEvent("app:search-settings-changed", (detail) => {
    const { settings } = (detail ?? {}) as { settings?: SearchSettings };
    if (Array.isArray(settings?.providers)) void store(() => settings);
  }), [store]);
  const save = useMutation({
    scope: { id: "search-settings" },
    mutationFn: (change: SearchChange) => api<SearchSettings>("/search/settings", failureShownByCaller({ method: "PUT", body: JSON.stringify(change) })),
    onMutate: (change) => {
      if (!pending.length) setFailure(null);
      setPending((now) => [...now, change]);
    },
    onSuccess: (saved) => store(() => saved),
    onError: (error) => setFailure(error),
    onSettled: (_saved, _error, change) => setPending((now) => now.filter((one) => one !== change)),
  });
  /** One real search on that source. */
  const test = async (id: string) => {
    const tested = await api<SearchSource>(`/search/providers/${encodeURIComponent(id)}/test`, failureShownByCaller({ method: "POST" }));
    await store((now) => now && { ...now, providers: now.providers.map((source) => (source.id === id ? tested : source)) });
    return tested;
  };
  return {
    query,
    settings: query.data && pending.reduce(withChange, query.data),
    save: save.mutate,
    saving: pending.length > 0,
    saved: save.isSuccess && !failure,
    saveError: failure,
    clearSaveError: () => { setFailure(null); save.reset(); },
    test,
  };
}
