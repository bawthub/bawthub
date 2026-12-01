"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useToolsOption, useToolsPageControls } from "@/app/tools/toolsPageControls";
import Link from "@/lib/AppLink";
import { useNavigationQuery } from "@/lib/navigation/client";
import { findMainMenuItem, resolveMainMenu } from "@/lib/navigation/main";
import type { ConfigSchemaResponse } from "@/app/tools/api-types";
import {
  buildSettingsIndex,
  searchSettings,
  settingsSections,
  unindexedSections,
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
    return settingsSections([...(findMainMenuItem(main, "settings")?.children ?? []), ...(tuning ? [tuning] : [])]);
  }, [navigation.data]);
  const index = useMemo(
    () => buildSettingsIndex(sections, schema.data?.settings, CURATED_KEYS, STATIC_SETTINGS_CONTROLS),
    [sections, schema.data],
  );
  const results = useMemo(() => searchSettings(index, query), [index, query]);
  const unindexed = useMemo(() => unindexedSections(sections, index), [sections, index]);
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

      {unindexed.length > 0 && (
        <p className="text-caption text-[var(--text-muted)]">
          Not indexed (controls are in static page code, so only the section name is searchable):{" "}
          {unindexed.map((s, i) => (
            <span key={s.href}>
              {i > 0 && ", "}
              <Link href={s.href} className="text-[var(--text-secondary)] underline-offset-2 hover:underline">
                {s.label}
              </Link>
            </span>
          ))}
        </p>
      )}
    </section>
  );
}
