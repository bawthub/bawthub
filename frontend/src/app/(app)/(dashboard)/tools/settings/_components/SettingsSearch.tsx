"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { ChevronRight } from "lucide-react";
import { useToolsOption, useToolsPageControls } from "@/app/tools/toolsPageControls";
import Link from "@/lib/AppLink";
import { useNavigationQuery } from "@/lib/navigation/client";
import { findMainMenuItem, resolveMainMenu } from "@/lib/navigation/main";
import type { ConfigSchemaResponse } from "@/app/tools/api-types";
import {
  buildSettingsIndex,
  searchSettings,
  settingsSections,
} from "../_lib/settingsSearch";
import { CURATED_KEYS } from "../_lib/tuningCuratedKeys";
import { STATIC_SETTINGS_CONTROLS } from "../_lib/staticSettingsKeywords";

async function fetchSchema(): Promise<ConfigSchemaResponse> {
  const res = await fetch("/api/chat/proxy/v1/config/schema", { cache: "no-store" });
  if (!res.ok) throw new Error(`config schema failed (${res.status})`);
  return (await res.json()) as ConfigSchemaResponse;
}

/** Search box over every indexed setting (TASK-921). Client-side only. */
export default function SettingsSearch() {
  const [query, setQuery] = useToolsOption<string>("/settings", "query", "");
  const navigation = useNavigationQuery();
  const schema = useQuery({ queryKey: ["config-schema"], queryFn: fetchSchema, staleTime: 5 * 60_000 });

  const sections = useMemo(() => {
    const main = resolveMainMenu(navigation.data);
    // Tuning edits most runtime settings but lives under Bots (TASK-2168);
    // it stays a searchable section so its results keep their page label.
    const tuning = findMainMenuItem(main, "bots.tuning");
    const settings = settingsSections(findMainMenuItem(main, "settings")?.children ?? []);
    return { settings, all: tuning ? [...settings, ...settingsSections([tuning])] : settings };
  }, [navigation.data]);
  const index = useMemo(
    () => buildSettingsIndex(sections.all, schema.data?.settings, CURATED_KEYS, STATIC_SETTINGS_CONTROLS),
    [sections, schema.data],
  );
  const results = useMemo(() => searchSettings(index, query), [index, query]);
  const settingCount = index.filter((e) => e.kind === "setting").length;
  const active = query.trim().length > 0;

  useToolsPageControls("/settings", {
    search: { label: "Search settings", value: query, onChange: setQuery },
    count: `${settingCount} settings`,
  });

  return (
    <section className="space-y-3" aria-label="Search settings">
      {schema.isError && (
        <p className="text-caption text-amber-300">Setting registry unavailable; only section names are searchable.</p>
      )}

      {active && (
        <ul className="divide-y divide-[var(--border-default)] overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)]">
          {results.length === 0 && (
            <li className="px-4 py-3 text-body text-[var(--text-secondary)]">No settings match “{query.trim()}”.</li>
          )}
          {results.map((r) => (
            <li key={`${r.kind}:${r.href}:${r.key ?? r.label}`}>
              <Link href={r.href} className="block px-4 py-3 transition hover:bg-[var(--surface-3)]">
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className="text-body font-medium text-[var(--text-primary)]">{r.label}</span>
                  <span className="text-caption text-[var(--text-muted)]">{r.sectionLabel}</span>
                </span>
                {r.key && r.key !== r.label && (
                  <span className="block break-all font-mono text-caption text-[var(--text-muted)]">{r.key}</span>
                )}
                {r.detail && (
                  <span className="mt-0.5 line-clamp-2 block text-caption text-[var(--text-secondary)]">{r.detail}</span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}

      {!active && (
        <ul aria-label="Settings sections" className="divide-y divide-[var(--border-default)] overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)]">
          {sections.settings.map((s) => (
            <li key={s.href}>
              <Link href={s.href} className="flex min-h-11 items-center gap-3 px-4 py-3 transition hover:bg-[var(--surface-3)]">
                <span className="min-w-0 flex-1">
                  <span className="block text-body font-medium text-[var(--text-primary)]">{s.label}</span>
                  {s.description && <span className="block truncate text-caption text-[var(--text-secondary)]">{s.description}</span>}
                </span>
                <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
