"use client";

import { useCallback, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toolsApi } from "@/app/tools/api";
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

export function settingsKey(slug: string | null | undefined) {
  return ["runtime-settings", "bot", slug] as const;
}

export function useContinuitySetting(selectedBot: string | null | undefined) {
  const qc = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: settingsKey(selectedBot),
    enabled: !!selectedBot,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const resp = await toolsApi.getRuntimeSettings("bot", selectedBot as string);
      const map: Record<string, unknown> = {};
      for (const s of resp.settings || []) map[s.key] = s.value;
      return map;
    },
  });

  // When data hasn't loaded yet (undefined — cache GC'd or first render),
  // default to "none" so the toggles show OFF rather than the old default of
  // "inline+summaries" which showed both as ON. The wrong default caused
  // clicks to invert intent: user sees "on", clicks to toggle, sends !true =
  // false — the opposite of what they wanted.
  const rawScope = typeof data?.[HISTORY_SCOPE_KEY] === "string" ? (data[HISTORY_SCOPE_KEY] as string) : (data ? "inline+summaries" : "none");
  const historyOn = rawScope.includes("inline");
  const summariesOn = rawScope.includes("summaries");

  // Track the in-flight write promise so callers can await it before sending
  // /new (prevents the race where /new arrives before the settings write).
  const pendingWriteRef = useRef<Promise<void> | null>(null);

  const writeScope = useCallback(
    (history: boolean, summaries: boolean) => {
      if (!selectedBot) return;
      const scope = composeScope(history, summaries);
      const continuity = scope !== "none";
      const qk = settingsKey(selectedBot);
      // Optimistic: patch both keys in the cached settings map immediately.
      qc.setQueryData<Record<string, unknown>>(qk, (prev) => ({
        ...(prev || {}),
        [HISTORY_SCOPE_KEY]: scope,
        [CONTINUITY_KEY]: continuity,
      }));
      const writePromise: Promise<void> = (async () => {
        try {
          await toolsApi.setRuntimeSetting("bot", HISTORY_SCOPE_KEY, scope, selectedBot);
          await toolsApi.setRuntimeSetting("bot", CONTINUITY_KEY, continuity, selectedBot);
        } catch (error) {
          console.error("Failed to save session-memory scope:", error);
        }
      })();
      pendingWriteRef.current = writePromise;
      void writePromise.finally(() => {
        qc.invalidateQueries({ queryKey: qk });
        if (pendingWriteRef.current === writePromise) {
          pendingWriteRef.current = null;
        }
      });
    },
    [qc, selectedBot],
  );

  // Read the CURRENT values from the query cache at call time rather than
  // capturing stale closure values. Fixes Bug 3: a stale `summariesOn` in
  // the `setHistory` closure could clobber the other toggle's live value.
  const setHistory = useCallback(
    (value: boolean) => {
      const cached = qc.getQueryData<Record<string, unknown>>(settingsKey(selectedBot));
      // TASK-851: no loaded settings means no known other bit to preserve.
      if (!cached) return;
      const currentScope = typeof cached?.[HISTORY_SCOPE_KEY] === "string" ? (cached[HISTORY_SCOPE_KEY] as string) : rawScope;
      const currentSummaries = currentScope.includes("summaries");
      writeScope(value, currentSummaries);
    },
    [qc, selectedBot, writeScope, rawScope],
  );

  const setSummaries = useCallback(
    (value: boolean) => {
      const cached = qc.getQueryData<Record<string, unknown>>(settingsKey(selectedBot));
      // TASK-851: no loaded settings means no known other bit to preserve.
      if (!cached) return;
      const currentScope = typeof cached?.[HISTORY_SCOPE_KEY] === "string" ? (cached[HISTORY_SCOPE_KEY] as string) : rawScope;
      const currentHistory = currentScope.includes("inline");
      writeScope(currentHistory, value);
    },
    [qc, selectedBot, writeScope, rawScope],
  );

  const toggleHistoryShortcut = useCallback(() => {
    const cached = qc.getQueryData<Record<string, unknown>>(settingsKey(selectedBot));
    // TASK-851: no loaded settings means no known other bit to preserve.
    if (!cached) return;
    const currentScope = typeof cached?.[HISTORY_SCOPE_KEY] === "string" ? (cached[HISTORY_SCOPE_KEY] as HistoryScope) : (rawScope as HistoryScope);
    const next = toggleHistoryShortcutScope(currentScope);
    writeScope(next.includes("inline"), next.includes("summaries"));
  }, [qc, selectedBot, rawScope, writeScope]);

  /**
   * Wait for any in-flight scope write to complete. Call before sending /new
   * so the backend sees the updated settings.
   */
  const flushWrite = useCallback(() => pendingWriteRef.current ?? Promise.resolve(), []);

  return { historyOn, summariesOn, setHistory, setSummaries, toggleHistoryShortcut, isLoading, flushWrite };
}
