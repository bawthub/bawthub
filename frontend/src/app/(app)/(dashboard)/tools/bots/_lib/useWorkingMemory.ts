"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { runtimeSetting, saveRuntimeSetting, useRuntimeSettings } from "@/app/tools/runtimeSettings";
import { mergeItem, type WorkingMemoryChanges, type WorkingMemoryItem, type WorkingMemoryList } from "./workingMemory";
import {
  WORKING_MEMORY_SETTING,
  savedItem,
  workingMemoryApi,
  type WorkingMemoryRefusal,
  type WorkingMemoryResult,
  type WorkingMemoryUpdate,
} from "./workingMemoryApi";

export interface WorkingMemoryState {
  list: WorkingMemoryList | null;
  refusal: WorkingMemoryRefusal | null;
  loading: boolean;
  enabledError: string | null;
  savingEnabled: boolean;
}

const EMPTY: WorkingMemoryState = {
  list: null,
  refusal: null,
  loading: true,
  enabledError: null,
  savingEnabled: false,
};

/**
 * One bot's working memory for one user, plus the bot's opt-in. Responses for
 * a bot/user pair that is no longer selected are dropped (stale-async guard).
 */
export function useWorkingMemory(botId: string, userId: string) {
  const [state, setState] = useState<WorkingMemoryState>(EMPTY);
  const queryClient = useQueryClient();
  const { data: settings, refetch: refetchSettings } = useRuntimeSettings(botId ? { type: "bot", slug: botId } : null);
  /** Null until the bot's settings have been read. */
  const enabled = settings ? runtimeSetting(settings, WORKING_MEMORY_SETTING) === true : null;
  // The selected bot/user pair; set by the selection effect below.
  const keyRef = useRef("");

  const patch = useCallback((forKey: string, next: Partial<WorkingMemoryState>) => {
    if (keyRef.current !== forKey) return;
    setState((prev) => ({ ...prev, ...next }));
  }, []);

  const reload = useCallback(async () => {
    const forKey = `${botId}\u0000${userId}`;
    patch(forKey, { loading: true });
    const [result] = await Promise.all([workingMemoryApi.list(botId, userId), refetchSettings()]);
    patch(forKey, {
      loading: false,
      list: result.ok ? result.data : null,
      refusal: result.ok ? null : result.refusal,
    });
  }, [botId, userId, patch, refetchSettings]);

  useEffect(() => {
    keyRef.current = `${botId}\u0000${userId}`;
    queueMicrotask(() => {
      setState(EMPTY);
      if (botId && userId) void reload();
    });
  }, [botId, userId, reload]);

  const setEnabled = useCallback(async (enabled: boolean) => {
    const forKey = `${botId}\u0000${userId}`;
    patch(forKey, { savingEnabled: true, enabledError: null });
    try {
      await saveRuntimeSetting(queryClient, { type: "bot", slug: botId }, WORKING_MEMORY_SETTING, enabled);
      patch(forKey, { savingEnabled: false });
    } catch (error) {
      patch(forKey, {
        savingEnabled: false,
        enabledError: error instanceof Error ? error.message : "Could not change the setting.",
      });
    }
  }, [botId, userId, patch, queryClient]);

  /** Replace one item in the list with the server's copy, unless the list already holds a newer revision. */
  const applyItem = useCallback((forKey: string, item: WorkingMemoryItem) => {
    if (keyRef.current !== forKey) return;
    setState((prev) => (prev.list ? { ...prev, list: mergeItem(prev.list, item) } : prev));
  }, []);

  const update = useCallback(async (
    item: WorkingMemoryItem,
    expectedRevision: number,
    changes: WorkingMemoryChanges,
  ): Promise<WorkingMemoryResult<WorkingMemoryUpdate>> => {
    const forKey = `${botId}\u0000${userId}`;
    const result = await workingMemoryApi.update(botId, userId, item.id, expectedRevision, changes);
    const saved = savedItem(result);
    if (saved) applyItem(forKey, saved);
    else if (result.ok === false && (result.refusal.code === "removed" || result.refusal.code === "not_found")) {
      void reload();
    }
    return result;
  }, [botId, userId, applyItem, reload]);

  /** Apply a newer server copy the card learned about (a conflict it has finished with). */
  const accept = useCallback((item: WorkingMemoryItem) => {
    applyItem(`${botId}\u0000${userId}`, item);
  }, [botId, userId, applyItem]);

  const remove = useCallback(async (item: WorkingMemoryItem, hard: boolean) => {
    const result = await workingMemoryApi.remove(botId, userId, item.id, hard);
    void reload();
    return result;
  }, [botId, userId, reload]);

  return { ...state, enabled, reload, setEnabled, update, accept, remove };
}
