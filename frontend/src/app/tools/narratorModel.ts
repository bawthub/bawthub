import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

import { endpointName, routeDescriptor } from "@/app/models/endpointOptions";
import { accountLabel, type ProviderDescriptor } from "@/app/providers/useProviders";
import { jobModelEndpoint } from "@/app/tools/jobModel";
import { GLOBAL_SETTINGS, runtimeSetting, useRuntimeSettings } from "@/app/tools/runtimeSettings";
import { requestJson } from "@/lib/apiClient";
import type { ModelEndpoint } from "@/lib/api-types";

/** The setting that names the model writing what Narrator says (TASK-4751). */
export const NARRATOR_MODEL_KEY = "narrator_model";

/** What Narrator would use, from `/v1/narrator-model`. */
export interface NarratorDefault {
  /** As model@account path. */
  model: string | null;
  /** "own": the bot's. "setting": chosen for every bot. "haiku": nobody chose, so BawtHub did. */
  source: "own" | "setting" | "haiku" | null;
  /** "disconnected": the chosen one can't be used now. */
  why_none: "private" | "local" | "no_haiku" | "disconnected" | null;
}

interface NarratorChoice { narrates_calls: boolean; narrator_model: string }

/** `own`: the model picked for that bot, to check it can be used. */
export function narratorDefault(slug: string | null, own = ""): Promise<NarratorDefault> {
  const query = new URLSearchParams({ ...(slug && { bot_id: slug }), ...(own && { model: own }) });
  return requestJson<NarratorDefault>(`/api/chat/proxy/v1/narrator-model?${query}`);
}

/** Whether saving `form` turns Narrator on or changes its model, so that model has to work. */
export function checksNarratorModel(form: NarratorChoice, saved: NarratorChoice | null): boolean {
  return form.narrates_calls && (!saved?.narrates_calls || saved.narrator_model !== form.narrator_model);
}

/** Why `form` can't be saved with what Narrator would use. */
export function narratorProblem(form: NarratorChoice, found: NarratorDefault): string | null {
  if (found.model) return null;
  return form.narrator_model ? "Connect the Narrator model's account or choose another model before saving." : "Choose a Narrator model before saving.";
}

/** What Narrator would use for a bot, or for all with `null`. `saved`: the bot as stored, since its tags and model decide it too. */
export function useNarratorDefault(slug: string | null, saved?: { tags: readonly string[] | null; endpoint_id: number | null } | null, enabled = true, own = "") {
  const chosenForAll = runtimeSetting(useRuntimeSettings(GLOBAL_SETTINGS).data, NARRATOR_MODEL_KEY) ?? null;
  return useQuery({
    queryKey: ["narrator-model", slug, own, chosenForAll, saved?.tags, saved?.endpoint_id],
    queryFn: () => narratorDefault(slug, own),
    enabled,
    staleTime: 10_000,
  });
}

/** The name of the account an access path uses, if it has one. */
export function useAccountOf(providers: readonly ProviderDescriptor[] | null) {
  return useCallback((accessPathKey: string) => accountLabel(accessPathKey, providers ?? []), [providers]);
}

/** "Claude Haiku 5.5 · Work": a saved ref in words, with whose key it uses. */
export function modelAndAccount(ref: string, endpoints: readonly ModelEndpoint[], accountOf: (key: string) => string | undefined): string {
  const endpoint = jobModelEndpoint(ref, endpoints);
  return endpoint ? `${endpointName(endpoint)} · ${accountOf(endpoint.access_path_key) ?? routeDescriptor(endpoint).label}` : ref;
}
