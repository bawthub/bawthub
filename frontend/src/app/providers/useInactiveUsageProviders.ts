"use client";

import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  GLOBAL_SETTINGS, fetchRuntimeSettings, runtimeSetting, saveRuntimeSetting, useRuntimeSettings,
} from "@/app/tools/runtimeSettings";

const KEY = "inactive_usage_providers";

export function parseInactiveUsageProviders(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

/**
 * Toggle one provider. The write replaces the whole list, so it always starts
 * from the server's current list, and a failed read aborts it rather than
 * overwrite every other hidden provider with just this one.
 */
export async function writeInactiveUsageProvider(qc: QueryClient, provider: string, value: boolean): Promise<void> {
  const current = parseInactiveUsageProviders(runtimeSetting(await fetchRuntimeSettings(qc, GLOBAL_SETTINGS), KEY));
  const next = value ? [...new Set([...current, provider])] : current.filter((id) => id !== provider);
  await saveRuntimeSetting(qc, GLOBAL_SETTINGS, KEY, next);
}

/** Controls quota visibility only; it never disables a provider or its credentials. */
export function useInactiveUsageProviders() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useRuntimeSettings(GLOBAL_SETTINGS, { staleTime: 5 * 60_000 });
  const inactive = parseInactiveUsageProviders(runtimeSetting(data, KEY));

  const setInactive = (provider: string, value: boolean) => writeInactiveUsageProvider(qc, provider, value);

  return { inactive: new Set(inactive), isLoading, error, setInactive };
}
