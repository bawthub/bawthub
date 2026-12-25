"use client";

import { useCallback, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toolsApi } from "@/app/tools/api";
import type { RuntimeSettingsResponse } from "@/app/tools/api-types";
import {
  ALL_SETTINGS_KEY, patchRuntimeSetting, runtimeSetting, runtimeSettingsKey, useRuntimeSettings,
} from "@/app/tools/runtimeSettings";
import { notifyRequestFailure } from "@/app/notifications/notifyRequestFailure";
import { toggleHistoryShortcutScope } from "./continuityShortcut";

/**
 * Persist the per-bot session-memory settings with an optimistic UI
 * (TASK-493/518). Replaces the legacy `useIncludeSummariesSetting`, which drove
 * the per-request `include_summaries` flag — inert on agent bots.
 *
 * Two fully INDEPENDENT controls, both bot_type-agnostic, resolved by the
 * backend's ONE context-assembly handler (`build_context_payload`):
 *  - `historyOn`   — carry raw recent messages.
 *  - `summariesOn` — carry rolling summaries.
 * Neither gates the other; both off => carry nothing (cold turn).
 *
 * The source of truth is `history_scope` (four values encoding the two bits).
 * `session_memory_continuity` is a MIRROR (= scope !== "none") written alongside
 * so legacy readers keep working. Both are runtime_settings (scope=bot), read/
 * written via `/v1/settings`. When a key is absent, the registry default applies
 * (both on), so the control reflects effective behavior, not "unset".
 */
export type HistoryScope = "inline+summaries" | "inline" | "summaries" | "none";

const CONTINUITY_KEY = "session_memory_continuity";
const HISTORY_SCOPE_KEY = "history_scope";

function composeScope(history: boolean, summaries: boolean): HistoryScope {
  if (history && summaries) return "inline+summaries";
  if (history) return "inline";
  if (summaries) return "summaries";
  return "none";
}

/** The stored scope, or both halves on when settings loaded without one; undefined before they load. */
function storedScope(settings: RuntimeSettingsResponse | undefined): HistoryScope | undefined {
  if (!settings) return undefined;
  const value = runtimeSetting(settings, HISTORY_SCOPE_KEY);
  return typeof value === "string" ? (value as HistoryScope) : "inline+summaries";
}

export function useContinuitySetting(selectedBot: string | null | undefined) {
  const qc = useQueryClient();

  const bot = useMemo(() => (selectedBot ? { type: "bot" as const, slug: selectedBot } : null), [selectedBot]);
  const { data, isLoading } = useRuntimeSettings(bot, { staleTime: 5 * 60_000 });

  // When data hasn't loaded yet (undefined — cache GC'd or first render),
  // default to "none" so the toggles show OFF rather than the old default of
  // "inline+summaries" which showed both as ON. The wrong default caused
  // clicks to invert intent: user sees "on", clicks to toggle, sends !true =
  // false — the opposite of what they wanted.
  const rawScope = storedScope(data) ?? "none";
  const historyOn = rawScope.includes("inline");
  const summariesOn = rawScope.includes("summaries");

  // Track the in-flight write promise so callers can await it before sending
  // /new (prevents the race where /new arrives before the settings write).
  const pendingWriteRef = useRef<Promise<void> | null>(null);

  const writeScope = useCallback(
    (history: boolean, summaries: boolean) => {
      if (!bot) return;
      const next = composeScope(history, summaries);
      const continuity = next !== "none";
      // Optimistic: both keys change in the shared cache at once.
      patchRuntimeSetting(qc, bot, HISTORY_SCOPE_KEY, next);
      patchRuntimeSetting(qc, bot, CONTINUITY_KEY, continuity);
      const writePromise: Promise<void> = (async () => {
        try {
          await toolsApi.setRuntimeSetting("bot", HISTORY_SCOPE_KEY, next, bot.slug);
          await toolsApi.setRuntimeSetting("bot", CONTINUITY_KEY, continuity, bot.slug);
        } catch (error) {
          notifyRequestFailure(error, "Couldn't save which messages carry over.");
          // Show what the server really holds.
          void qc.invalidateQueries({ queryKey: runtimeSettingsKey(bot) });
          void qc.invalidateQueries({ queryKey: ALL_SETTINGS_KEY });
          // A /new waiting on this must not start with the old setting.
          throw error;
        }
      })();
      pendingWriteRef.current = writePromise;
      const settled = () => {
        if (pendingWriteRef.current === writePromise) pendingWriteRef.current = null;
      };
      writePromise.then(settled, settled);
    },
    [qc, bot],
  );

  // Read the CURRENT scope from the query cache at call time rather than
  // capturing stale closure values. Fixes Bug 3: a stale `summariesOn` in
  // the `setHistory` closure could clobber the other toggle's live value.
  // TASK-851: undefined while no settings are loaded, when there is no known
  // other bit to preserve, so every control below does nothing.
  const currentScope = useCallback(
    () => (bot ? storedScope(qc.getQueryData<RuntimeSettingsResponse>(runtimeSettingsKey(bot))) : undefined),
    [qc, bot],
  );

  const setHistory = useCallback((value: boolean) => {
    const current = currentScope();
    if (current) writeScope(value, current.includes("summaries"));
  }, [currentScope, writeScope]);

  const setSummaries = useCallback((value: boolean) => {
    const current = currentScope();
    if (current) writeScope(current.includes("inline"), value);
  }, [currentScope, writeScope]);

  const toggleHistoryShortcut = useCallback(() => {
    const current = currentScope();
    if (!current) return;
    const next = toggleHistoryShortcutScope(current);
    writeScope(next.includes("inline"), next.includes("summaries"));
  }, [currentScope, writeScope]);

  /**
   * Wait for any in-flight scope write to complete. Call before sending /new
   * so the backend sees the updated settings. Rejects when that write failed.
   */
  const flushWrite = useCallback(() => pendingWriteRef.current ?? Promise.resolve(), []);

  return { historyOn, summariesOn, setHistory, setSummaries, toggleHistoryShortcut, isLoading, flushWrite };
}
