/**
 * The one place the UI reads and writes llm-bawt runtime settings (TASK-3978).
 *
 * Every reader shares these cache keys and caches the server's own response, and
 * every write updates all of them, so a setting changed on one screen is right on
 * the others.
 */

import { useQuery, type QueryClient } from "@tanstack/react-query";
import { toolsApi } from "@/app/tools/api";
import type { RuntimeSettingsResponse, SettingsResponse } from "@/app/tools/api-types";

export type SettingsScope = { type: "global" } | { type: "bot"; slug: string };

export const GLOBAL_SETTINGS: SettingsScope = { type: "global" };
/** Every scope's rows at once (Settings › Tuning). */
export const ALL_SETTINGS_KEY = ["runtime-settings", "all"] as const;

export function runtimeSettingsKey(scope: SettingsScope) {
  return scope.type === "global"
    ? (["runtime-settings", "global"] as const)
    : (["runtime-settings", "bot", scope.slug] as const);
}

const slugOf = (scope: SettingsScope) => (scope.type === "bot" ? scope.slug : undefined);

export function runtimeSettingsQuery(scope: SettingsScope) {
  return {
    queryKey: runtimeSettingsKey(scope),
    queryFn: () => toolsApi.getRuntimeSettings(scope.type, slugOf(scope)),
  };
}

/** One scope's own stored rows. A null scope reads nothing yet. */
export function useRuntimeSettings(
  scope: SettingsScope | null,
  { enabled = true, staleTime = 10_000 }: { enabled?: boolean; staleTime?: number } = {},
) {
  return useQuery({
    ...runtimeSettingsQuery(scope ?? { type: "bot", slug: "" }),
    enabled: enabled && scope !== null,
    staleTime,
  });
}

/** Every scope's rows, for the screen that shows them all. */
export function useAllRuntimeSettings() {
  return useQuery({ queryKey: ALL_SETTINGS_KEY, queryFn: () => toolsApi.getAllRuntimeSettings(), staleTime: 10_000 });
}

/** The typed registry behind the settings: labels, help, defaults and where each applies. */
export function useConfigSchema() {
  return useQuery({ queryKey: ["config-schema"], queryFn: () => toolsApi.getConfigSchema(), staleTime: 5 * 60_000 });
}

/** Read a scope from the server now; other screens get the same answer. */
export function fetchRuntimeSettings(client: QueryClient, scope: SettingsScope): Promise<RuntimeSettingsResponse> {
  return client.fetchQuery({ ...runtimeSettingsQuery(scope), staleTime: 0 });
}

/** A key's stored value; undefined when the scope has no row for it. */
export function runtimeSetting(data: Pick<RuntimeSettingsResponse, "settings"> | undefined, key: string): unknown {
  return data?.settings?.find((row) => row.key === key)?.value;
}

type SettingRecord = SettingsResponse["settings"][number];

/** The all-scopes list after one write or removal, matching what the server now holds. */
export function applyRecordChange(
  records: readonly SettingRecord[],
  change: { scope_type: "global" | "bot"; scope_id: string; key: string; value?: unknown; removed?: boolean },
): SettingRecord[] {
  const same = (r: SettingRecord) =>
    r.key === change.key &&
    r.scope_type === change.scope_type &&
    (change.scope_type === "global" || r.scope_id === change.scope_id);
  const rest = records.filter((r) => !same(r));
  if (change.removed) return rest;
  return [...rest, { scope_type: change.scope_type, scope_id: change.scope_id, key: change.key, value: change.value }];
}

/** Update a cached copy; a read already on its way may predate the change, so start it again. */
function patchCached<T>(client: QueryClient, queryKey: readonly unknown[], update: (old: T) => T): void {
  const filter = { queryKey, exact: true };
  if (client.getQueryData<T>(queryKey) === undefined) {
    // React Query reuses a first read unless it is cancelled.
    void client.cancelQueries(filter).then(() => client.invalidateQueries(filter));
    return;
  }
  client.setQueryData<T>(queryKey, (old) => (old === undefined ? old : update(old)));
  if (client.isFetching(filter)) void client.invalidateQueries(filter);
}

/** Put one change (undefined removes the row) into every cached copy. */
export function patchRuntimeSetting(client: QueryClient, scope: SettingsScope, key: string, value: unknown): void {
  const removed = value === undefined;
  patchCached<RuntimeSettingsResponse>(client, runtimeSettingsKey(scope), (old) => ({
    ...old,
    settings: [...old.settings.filter((row) => row.key !== key), ...(removed ? [] : [{ key, value }])],
  }));
  patchCached<SettingsResponse>(client, ALL_SETTINGS_KEY, (old) => ({
    ...old,
    settings: applyRecordChange(old.settings, { scope_type: scope.type, scope_id: slugOf(scope) ?? "*", key, value, removed }),
  }));
}

/** Save one setting, then show it everywhere. Throws, changing nothing, when the server refuses. */
export async function saveRuntimeSetting(
  client: QueryClient | undefined, scope: SettingsScope, key: string, value: unknown,
): Promise<void> {
  await toolsApi.setRuntimeSetting(scope.type, key, value, slugOf(scope));
  if (client) patchRuntimeSetting(client, scope, key, value);
}

/** Remove one stored setting so the scope inherits again. */
export async function clearRuntimeSetting(
  client: QueryClient | undefined, scope: SettingsScope, key: string,
): Promise<void> {
  await toolsApi.deleteRuntimeSetting(scope.type, key, slugOf(scope));
  if (client) patchRuntimeSetting(client, scope, key, undefined);
}
