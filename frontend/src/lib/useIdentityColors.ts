"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { onAppResync } from "@/app/chat/stream/appResync";
import { acceptPaletteEvent, BOT_COLORS_CHANGED_WINDOW_EVENT, resolvePaletteRead, parseBotColorsChanged } from "@/lib/botColorsLive";
import {
  buildColorMap,
  mergeColorOptions,
  type BotColorMap,
  type BotColorRecord,
} from "@/lib/botColorUtils";

export async function fetchIdentityColorRecords(): Promise<BotColorRecord[]> {
  const response = await fetch("/api/bot-colors");
  if (!response.ok) throw new Error(`Color lookup failed (${response.status})`);
  const payload = await response.json() as { colors?: BotColorRecord[]; asOf?: number } | null;
  if (!Array.isArray(payload?.colors)) throw new Error("Invalid color lookup response");
  // A failed refetch must retain React Query's last good palette, not replace
  // configured colors with an empty successful result (which paints bots gray).
  return resolvePaletteRead(payload.asOf, payload.colors);
}

const queryOptions = {
  queryKey: ["bot-colors"] as const,
  queryFn: fetchIdentityColorRecords,
  // Streaming first (TASK-3183): loaded once; edits arrive as
  // bot_colors_changed with the whole palette, and app:resync reloads.
  staleTime: Infinity,
  gcTime: Infinity,
};

/**
 * App-shell singleton (AppLayoutClient): writes `bot_colors_changed` palettes
 * into the shared query and reloads it on app:resync.
 */
export function useBotColorsLiveSync(): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    const onChanged = (event: Event) => {
      const parsed = parseBotColorsChanged((event as CustomEvent).detail);
      const colors = parsed && acceptPaletteEvent(parsed);
      if (colors) queryClient.setQueryData(queryOptions.queryKey, colors);
    };
    window.addEventListener(BOT_COLORS_CHANGED_WINDOW_EVENT, onChanged);
    const offResync = onAppResync(() => { void queryClient.invalidateQueries({ queryKey: queryOptions.queryKey }); }, undefined, { spread: true });
    return () => {
      window.removeEventListener(BOT_COLORS_CHANGED_WINDOW_EVENT, onChanged);
      offResync();
    };
  }, [queryClient]);
}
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
