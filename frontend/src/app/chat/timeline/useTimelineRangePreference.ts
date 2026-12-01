import { useCallback, useEffect, useState } from "react";
import { usePreferences } from "@/lib/preferences";
import { legacyPreferenceOwner } from "@/lib/legacyPreferenceOwner";
import { useChatUiStore } from "../useChatUiStore";
import { DEFAULT_TIMELINE_RANGE, isTimelineRange, type TimelineRange } from "./timelineRange";

export const timelineRangePreferenceKey = (bot: string) => `chat-timeline-range-v1:${bot}`;

/** Account+bot authority is the shared preference bootstrap, never localStorage.
 * Only pre-upgrade values remain in the old store, until safely imported. */
export function useTimelineRangePreference(bot: string) {
  const { get, owner, loading, loadError, initialize, set } = usePreferences();
  const legacy = useChatUiStore((s) => s.byBot[bot]?.timelineRange);
  const consume = useChatUiStore((s) => s.consumeLegacyTimelineRange);
  const key = timelineRangePreferenceKey(bot);
  const saved = get<unknown>(key, undefined);
  const account = !!owner && owner !== "_anonymous";
  const claimed = account && legacyPreferenceOwner() === owner;
  const candidate = claimed && isTimelineRange(legacy) ? legacy : undefined;
  const [anonymous, setAnonymous] = useState<{ bot: string; range: TimelineRange } | null>(null);
  const [migrationFailure, setMigrationFailure] = useState<string | null>(null);
  const failed = migrationFailure === key;
  const ready = !loading || loadError;
  const readOnly = loading || loadError || owner === null;
  const range = isTimelineRange(saved) ? saved
    : saved !== undefined ? DEFAULT_TIMELINE_RANGE
    : candidate ?? (owner === "_anonymous" && anonymous?.bot === bot ? anonymous.range : DEFAULT_TIMELINE_RANGE);

  useEffect(() => {
    if (loading || loadError || !account || !claimed || legacy === undefined) return;
    if (saved !== undefined || !isTimelineRange(legacy)) {
      consume(bot);
      return;
    }
    let cancelled = false;
    void initialize(key, legacy).then(() => {
      // Only the first claimed owner can consume unscoped data. A failed or
      // interrupted import keeps every other bot's legacy value intact.
      consume(bot);
      if (!cancelled) setMigrationFailure(null);
    }).catch(() => { if (!cancelled) setMigrationFailure(key); });
    return () => { cancelled = true; };
  }, [loading, loadError, initialize, account, claimed, legacy, saved, key, bot, consume]);

  const setRange = useCallback((next: TimelineRange) => {
    if (readOnly || !isTimelineRange(next)) return;
    if (account) set(key, next);
    else if (owner === "_anonymous") setAnonymous({ bot, range: next });
  }, [readOnly, account, set, key, owner, bot, setAnonymous]);

  return {
    range, setRange, ready,
    readOnlyHint: readOnly ? "Saved ranges unavailable. Showing a read-only range; retrying preferences…" : null,
    migrationHint: failed ? "Your old range could not be imported yet. New choices can still be saved." : null,
  };
}
