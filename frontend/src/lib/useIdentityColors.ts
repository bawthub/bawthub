"use client";

import { useQuery } from "@tanstack/react-query";
import {
  buildColorMap,
  mergeColorOptions,
  type BotColorMap,
  type BotColorRecord,
} from "@/lib/botColorUtils";

export async function fetchIdentityColorRecords(): Promise<BotColorRecord[]> {
  const response = await fetch("/api/bot-colors");
  if (!response.ok) throw new Error(`Color lookup failed (${response.status})`);
  const payload = await response.json() as { colors?: BotColorRecord[] } | null;
  if (!Array.isArray(payload?.colors)) throw new Error("Invalid color lookup response");
  // A failed refetch must retain React Query's last good palette, not replace
  // configured colors with an empty successful result (which paints bots gray).
  return payload.colors;
}

const queryOptions = {
  queryKey: ["bot-colors"] as const,
  queryFn: fetchIdentityColorRecords,
  staleTime: 60_000,
  gcTime: 300_000,
};
const FALLBACK_OPTIONS = mergeColorOptions([]);
const FALLBACK_MAP = buildColorMap([]);

export function useIdentityColorOptions(): BotColorRecord[] {
  const { data } = useQuery({ ...queryOptions, select: mergeColorOptions });
  return data ?? FALLBACK_OPTIONS;
}

export function useIdentityColorMapState() {
  const { data, errorUpdateCount, refetch } = useQuery({ ...queryOptions, select: buildColorMap });
  // Once an initial lookup has failed, keep the transcript readable during Retry.
  return { colorMap: data ?? FALLBACK_MAP, paletteReady: data !== undefined, paletteFailed: data === undefined && errorUpdateCount > 0, retryPalette: refetch };
}

export function useIdentityColorMap(): BotColorMap {
  return useIdentityColorMapState().colorMap;
}
