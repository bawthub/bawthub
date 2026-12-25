"use client";

// Settings › Tuning (TASK-3195 v2): every runtime setting, grouped by topic,
// with its source shown as words and a coloured edge, edited in place.

import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Input, Select } from "@/lib/ui";
import { ViewTabs } from "@/lib/ui/ViewTabs";
import { useBots } from "@/lib/useBots";
import { useBotIcon } from "@/app/chat/useBotIcon";
import SectionHeader from "../_components/SectionHeader";
import { CURATED_KEYS } from "../_lib/tuningCuratedKeys";
import {
  GLOBAL_SETTINGS, clearRuntimeSetting, saveRuntimeSetting, useAllRuntimeSettings, useConfigSchema, type SettingsScope,
} from "@/app/tools/runtimeSettings";
import {
  buildSettings,
  filterCounts,
  filterSettings,
  groupSettings,
  visibleSettings,
  type TuningFilter,
} from "./tuningModel";
import { TuningRow, type RowActions, type Scope } from "./TuningRow";

const ALL = "__all__";

const settingsScope = (scope: Scope): SettingsScope =>
  scope.type === "bot" ? { type: "bot", slug: scope.bot } : GLOBAL_SETTINGS;

export default function TuningSettingsPage() {
  const queryClient = useQueryClient();
  const { bots } = useBots();
  const botIcon = useBotIcon();

  const settingsQuery = useAllRuntimeSettings();
  const schemaQuery = useConfigSchema();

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

  const actions: RowActions = useMemo(
    () => ({
      save: (setting, scope: Scope, value) => saveRuntimeSetting(queryClient, settingsScope(scope), setting.key, value),
      remove: (setting, scope: Scope) => clearRuntimeSetting(queryClient, settingsScope(scope), setting.key),
    }),
    [queryClient],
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
