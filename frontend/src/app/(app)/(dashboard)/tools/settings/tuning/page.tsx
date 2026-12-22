"use client";

// Settings › Tuning (TASK-3195 v2): every runtime setting, grouped by topic,
// with its source shown as words and a coloured edge, edited in place.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Input, Select } from "@/lib/ui";
import { ViewTabs } from "@/lib/ui/ViewTabs";
import { useBots } from "@/lib/useBots";
import { useBotIcon } from "@/app/chat/useBotIcon";
import SectionHeader from "../_components/SectionHeader";
import { CURATED_KEYS } from "../_lib/tuningCuratedKeys";
import type { ConfigSchemaResponse } from "@/app/tools/api-types";
import {
  applyRecordChange,
  buildSettings,
  filterCounts,
  filterSettings,
  groupSettings,
  visibleSettings,
  type SettingRecord,
  type TuningFilter,
} from "./tuningModel";
import { TuningRow, type RowActions, type Scope } from "./TuningRow";

interface SettingsListResponse {
  settings: SettingRecord[];
  total_count: number;
}

const SETTINGS_KEY = ["llm-settings", "all"] as const;
const ALL = "__all__";

async function check(res: Response, what: string) {
  if (!res.ok) throw new Error(`${what} failed (${res.status}): ${await res.text()}`);
}

export default function TuningSettingsPage() {
  const queryClient = useQueryClient();
  const { bots } = useBots();
  const botIcon = useBotIcon();

  const settingsQuery = useQuery<SettingsListResponse>({
    queryKey: SETTINGS_KEY,
    queryFn: async () => {
      const res = await fetch("/api/llm/settings/all?limit=1000", { cache: "no-store" });
      await check(res, "Loading settings");
      return (await res.json()) as SettingsListResponse;
    },
    staleTime: 10_000,
  });

  const schemaQuery = useQuery<ConfigSchemaResponse>({
    queryKey: ["config-schema"],
    queryFn: async () => {
      const res = await fetch("/api/chat/proxy/v1/config/schema", { cache: "no-store" });
      await check(res, "Loading the settings list");
      return (await res.json()) as ConfigSchemaResponse;
    },
    staleTime: 5 * 60_000,
  });

  const [viewKey, setViewKey] = useState<string>(ALL);
  const viewBot = viewKey === ALL ? null : viewKey;
  const [filter, setFilter] = useState<TuningFilter>("all");
  const [search, setSearch] = useState("");

  const settings = useMemo(
    () =>
      buildSettings(settingsQuery.data?.settings ?? [], schemaQuery.data?.settings, CURATED_KEYS, schemaQuery.data?.groups ?? []),
    [settingsQuery.data?.settings, schemaQuery.data],
  );
  const visible = useMemo(() => visibleSettings(settings, viewBot), [settings, viewBot]);
  const counts = useMemo(() => filterCounts(visible, viewBot), [visible, viewBot]);
  const groups = useMemo(
    () => groupSettings(filterSettings(visible, viewBot, filter, search)),
    [visible, viewBot, filter, search],
  );

  const botList = useMemo(() => bots.map((b) => ({ slug: b.slug, name: b.name || b.slug })), [bots]);
  const botName = useCallback((slug: string) => botList.find((b) => b.slug === slug)?.name ?? slug, [botList]);

  // Writes patch the cached list with what the server now holds (no refetch).
  const patch = useCallback(
    (change: Parameters<typeof applyRecordChange>[1]) =>
      queryClient.setQueryData<SettingsListResponse>(SETTINGS_KEY, (old) =>
        old ? { ...old, settings: applyRecordChange(old.settings, change) } : old,
      ),
    [queryClient],
  );

  const actions: RowActions = useMemo(
    () => ({
      save: async (setting, scope: Scope, value) => {
        const scope_id = scope.type === "bot" ? scope.bot : null;
        const res = await fetch("/api/llm/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scope_type: scope.type, scope_id, key: setting.key, value }),
        });
        await check(res, "Save");
        patch({ scope_type: scope.type, scope_id: scope_id ?? "*", key: setting.key, value });
      },
      remove: async (setting, scope: Scope) => {
        const params = new URLSearchParams({ scope_type: scope.type, key: setting.key });
        if (scope.type === "bot") params.set("scope_id", scope.bot);
        const res = await fetch(`/api/llm/settings?${params.toString()}`, { method: "DELETE" });
        await check(res, "Remove");
        patch({ scope_type: scope.type, scope_id: scope.type === "bot" ? scope.bot : "*", key: setting.key, removed: true });
      },
    }),
    [patch],
  );

  const viewOptions = useMemo(
    () => [{ value: ALL, label: "All bots" }, ...botList.map((b) => ({ value: b.slug, label: b.name, icon: botIcon(b.slug) }))],
    [botList, botIcon],
  );
  const pills: { id: TuningFilter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "changed", label: "Changed" },
    { id: "overrides", label: viewBot ? `${botName(viewBot)}'s own` : "Bot overrides" },
  ];
  const error = settingsQuery.error ?? schemaQuery.error;

  return (
    <>
      <SectionHeader title="Defaults & Tuning" description="Every runtime setting: what all bots use, and which bots set their own." />

      <div className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative w-full sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, key or help…" className="!pl-8" />
          </div>
          <div className="flex items-center gap-2 text-caption text-[var(--text-secondary)]">
            <span>Viewing:</span>
            <Select value={viewKey} onChange={setViewKey} options={viewOptions} size="sm" menuMinWidth={180} />
          </div>
        </div>

        <ViewTabs
          label="Filter settings"
          idBase="tuning-filter"
          items={pills.map((p) => ({ key: p.id, label: p.label, count: counts[p.id] }))}
          value={filter}
          onChange={setFilter}
          panel={false}
        />

        {settingsQuery.isLoading || schemaQuery.isLoading ? (
          <div className="flex items-center gap-2 py-6 text-body text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading settings…
          </div>
        ) : error ? (
          <div className="rounded-xl border border-red-300/25 bg-red-400/10 px-3 py-2 text-caption text-red-100">
            {error instanceof Error ? error.message : "Failed to load settings."}
          </div>
        ) : groups.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-default)] px-4 py-6 text-center text-body text-[var(--text-secondary)]">
            No settings match.
          </div>
        ) : (
          groups.map((g) => (
            <section key={g.group} className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-2 sm:px-3">
              <h3 className="px-1 pb-1 text-caption font-semibold uppercase tracking-wider text-[var(--text-muted)]">{g.group}</h3>
              <ul>
                {g.settings.map((s) => (
                  <TuningRow key={s.key} setting={s} viewBot={viewBot} botName={botName} botIcon={botIcon} bots={botList} actions={actions} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </>
  );
}
