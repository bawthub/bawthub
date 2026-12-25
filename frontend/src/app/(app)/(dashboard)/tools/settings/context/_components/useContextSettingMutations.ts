import { useContext, useRef, useState } from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { clearRuntimeSetting, saveRuntimeSetting, type SettingsScope } from "@/app/tools/runtimeSettings";

export type ContextScope = SettingsScope;

/**
 * Every query that shows what a bot resolves from these settings. A save in one
 * view (bot panel, /new preview, global page) must refresh the others too: they
 * have a 30 s staleTime and no window-focus refetch, so they would otherwise show
 * old values. The stored settings themselves are updated by saveRuntimeSetting.
 */
export const CONTEXT_QUERY_KEYS = [["bot-context"], ["context-seed-preview"]] as const;

// Default cancelRefetch: a read already in flight before the save is cancelled and restarted,
// so pre-save data can never satisfy the post-save refresh.
export function invalidateContextQueries(client: Pick<QueryClient, "invalidateQueries"> | undefined): Promise<unknown> {
  if (!client) return Promise.resolve();
  return Promise.all(CONTEXT_QUERY_KEYS.map((queryKey) => client.invalidateQueries({ queryKey: [...queryKey] })));
}

/** The list and calculated-budget controls share one save/reset path. */
export function useContextSettingMutations(scope: ContextScope, onSaved?: () => unknown) {
  const queryClient = useContext(QueryClientContext);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  /** Resolves true once written. */
  async function mutate(key: string, action: "save" | "reset", value?: unknown): Promise<boolean> {
    if (pending.current) return false;
    pending.current = true;
    setBusyKey(key);
    setError(null);
    try {
      if (action === "save") await saveRuntimeSetting(queryClient, scope, key, value);
      else await clearRuntimeSetting(queryClient, scope, key);
      // Sequenced: onSaved runs after the shared refresh so the two don't race on one query.
      await invalidateContextQueries(queryClient);
      await onSaved?.();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : `Failed to ${action} ${key}`);
      return false;
    } finally {
      pending.current = false;
      setBusyKey(null);
    }
  }

  return {
    busyKey,
    error,
    save: (key: string, value: unknown) => mutate(key, "save", value),
    reset: (key: string) => mutate(key, "reset"),
  };
}
