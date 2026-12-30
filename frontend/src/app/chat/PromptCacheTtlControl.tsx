"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Timer } from "lucide-react";
import React from "react";

import {
  GLOBAL_SETTINGS, clearRuntimeSetting, fetchRuntimeSettings, saveRuntimeSetting, useRuntimeSettings, type SettingsScope,
} from "@/app/tools/runtimeSettings";
import {
  PROMPT_CACHE_TTL_KEY,
  TTL_INHERIT,
  TTL_STORED,
  normalizePromptCacheTtl,
  resolvePromptCacheTtl,
  storedRow,
  ttlSelectValue,
  type StoredSettingRow,
} from "@/app/(app)/(dashboard)/tools/bots/_lib/promptCacheTtl";
import { useBotBySlug } from "@/lib/useBots";
import { ADMIN_ONLY_SHORT, useIsAdmin } from "@/lib/useIsAdmin";
import { Select } from "@/lib/ui";
import { emitAppEvent } from "@/lib/appEvents";

export type CacheTtlSave = { action: "none" } | { action: "delete" } | { action: "set"; value: string };

/** What a menu choice does to the bot's prompt_cache_ttl row, judged against a
 * freshly fetched row. Default deletes the row; TTL_STORED keeps an unrecognized
 * stored value untouched. Writes only this one key, so other settings are safe. */
export function planCacheTtlSave(fresh: StoredSettingRow, choice: string): CacheTtlSave {
  if (choice === TTL_STORED) return { action: "none" };
  if (choice === TTL_INHERIT) return fresh ? { action: "delete" } : { action: "none" };
  const value = normalizePromptCacheTtl(choice);
  if (!value) return { action: "none" };
  return fresh && fresh.value === value ? { action: "none" } : { action: "set", value };
}

/** The "Default (…)" label: what the bot gets with no row of its own. */
export function defaultTtlLabel(global: StoredSettingRow): string {
  const resolved = resolvePromptCacheTtl(null, global);
  return resolved.value ? `Default (${resolved.value})` : "Default";
}

/** Per-bot Claude prompt cache TTL (runtime setting prompt_cache_ttl), shown
 * only for claude-code bots. Uses the same settings API as the Bots page. */
function PromptCacheTtlControl({ botSlug }: { botSlug: string }): React.ReactElement | null {
  const { bot } = useBotBySlug(botSlug);
  const isAdmin = useIsAdmin();
  const queryClient = useQueryClient();
  const isClaudeCode = (bot?.agent_backend ?? "").toLowerCase() === "claude-code";
  const scope: SettingsScope = { type: "bot", slug: botSlug };
  const botQuery = useRuntimeSettings(scope, { enabled: isClaudeCode && isAdmin, staleTime: 60_000 });
  const globalQuery = useRuntimeSettings(GLOBAL_SETTINGS, { enabled: isClaudeCode && isAdmin, staleTime: 60_000 });
  const saveMutation = useMutation({
    mutationFn: async (choice: string) => {
      // Refetch before deciding, so a stale cache never rewrites a newer row.
      const fresh = await fetchRuntimeSettings(queryClient, scope);
      const plan = planCacheTtlSave(storedRow(fresh.settings, PROMPT_CACHE_TTL_KEY), choice);
      if (plan.action === "delete") await clearRuntimeSetting(queryClient, scope, PROMPT_CACHE_TTL_KEY);
      if (plan.action === "set") await saveRuntimeSetting(queryClient, scope, PROMPT_CACHE_TTL_KEY, plan.value);
      return plan;
    },
    onSuccess: (plan) => {
      if (plan.action !== "none") emitAppEvent("app:bots-updated");
    },
  });

  if (!isClaudeCode) return null;

  const botRow = storedRow(botQuery.data?.settings, PROMPT_CACHE_TTL_KEY);
  const globalRow = storedRow(globalQuery.data?.settings, PROMPT_CACHE_TTL_KEY);
  const current = saveMutation.isPending && saveMutation.variables ? saveMutation.variables : ttlSelectValue(botRow);
  const options = [
    { value: TTL_INHERIT, label: defaultTtlLabel(globalRow) },
    { value: "5m", label: "5m" },
    { value: "1h", label: "1h" },
    ...(current === TTL_STORED ? [{ value: TTL_STORED, label: "Custom" }] : []),
  ];
  const caught = botQuery.error ?? globalQuery.error ?? saveMutation.error;
  const error = caught instanceof Error ? caught.message : caught ? "Couldn't update cache TTL" : null;
  const loading = botQuery.isLoading || globalQuery.isLoading;

  return (
    <div
      className="flex h-9 items-center gap-2 whitespace-nowrap border-t border-white/5 px-3"
      title={error ?? "Prompt cache lifetime, from the next message. 1h costs more to write and helps when gaps between messages exceed 5 minutes."}
    >
      <Timer className={`h-3.5 w-3.5 flex-shrink-0 ${error ? "text-red-300" : "text-white/75"}`} />
      <span className="text-caption text-white/80">Cache</span>
      {!isAdmin ? (
        <span className="ml-auto text-caption text-white/55">{ADMIN_ONLY_SHORT}</span>
      ) : loading ? (
        <Loader2 className="ml-auto h-4 w-4 animate-spin text-white/40" />
      ) : (
        <Select<string>
          className="ml-auto w-[7.25rem]"
          value={current}
          onChange={(choice) => { if (!saveMutation.isPending && choice !== current) saveMutation.mutate(choice); }}
          options={options}
          size="sm"
          align="end"
          disabled={saveMutation.isPending || !botQuery.data}
          error={!!error}
          triggerClassName="!min-h-7 !h-7 bg-white/[0.04] py-0 text-caption"
        />
      )}
    </div>
  );
}

export default React.memo(PromptCacheTtlControl);
