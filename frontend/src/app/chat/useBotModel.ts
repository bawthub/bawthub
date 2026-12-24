"use client";

import { useEffect, useState } from "react";
import { fetchLatestTurnModel } from "./turnLogs";

/**
 * Resolve the model a bot is currently running, for display in the usage
 * popover header. The token-usage payload doesn't carry a model, but each
 * turn-log row does (`model`, e.g. "claude-opus-1m"), so we read the latest
 * turn-log entry for the bot.
 *
 * Fetches once per bot on mount (the popover mounts only while open), mirroring
 * useUsage's "fresh as of the click" model — no polling.
 */
export function useBotModel(botId: string | null): string | null {
  const [model, setModel] = useState<string | null>(null);

  useEffect(() => {
    if (!botId) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      setModel(null);
      const latest = await fetchLatestTurnModel(botId);
      if (!cancelled) setModel(latest);
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [botId]);

  // No bot → no model; don't keep showing the previous bot's.
  return botId ? model : null;
}
