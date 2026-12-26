"use client";

import { useIdentityColorMap } from "@/lib/useIdentityColors";
import type { BotColorMap } from "@/lib/botColorUtils";

/** Backward-compatible chat alias for the shared identity color palette. */
export function useBotColors(): BotColorMap {
  return useIdentityColorMap();
}
