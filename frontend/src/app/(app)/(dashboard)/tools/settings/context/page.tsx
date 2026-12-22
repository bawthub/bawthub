"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toolsApi, type ConfigSchemaResponse, type RuntimeSettingsResponse } from "@/app/tools/api";
import SectionHeader from "../_components/SectionHeader";
import BotPreviewStrip from "./_components/BotPreviewStrip";
import ContextSettingsList, { type ResolvedSetting } from "./_components/ContextSettingsList";
import { ProvenanceLegend } from "./_components/ProvenanceMark";
import SeedPreviewModal from "./_components/SeedPreviewModal";
import InfoTip from "@/app/_components/InfoTip";
import { ALL_CONTEXT_KEYS } from "./_lib/contextModel";

interface SchemaEntry {
  label?: string;
  help?: string;
  default?: unknown;
  type?: string;
}

/**
 * Context management — the guided global surface (TASK-620). Explains the whole
 * context ladder, lets you set GLOBAL defaults for every context knob (with
 * default-vs-override marking), and jumps to any bot's live calculated /new
 * preview. Per-bot overrides + budget live embedded on each bot's page.
 */
export default function ContextSettingsPage() {
  const { data, isPending: loading, error, refetch } = useQuery({
    queryKey: ["global-context-settings"],
    queryFn: async () => {
      const [schemaRes, globalRes] = await Promise.all([
        toolsApi.getConfigSchema(), toolsApi.getRuntimeSettings("global"),
      ]);
      const schema = ((schemaRes as ConfigSchemaResponse).settings ?? {}) as Record<string, SchemaEntry>;
      return { schema, resolved: buildGlobalResolved(schema, globalRes) };
    },
  });
  const schema = data?.schema ?? {};
  const resolved = data?.resolved ?? new Map<string, ResolvedSetting>();

  // Bot picker for the live preview.
  const [previewSlug, setPreviewSlug] = useState<string | null>(null);

  return (
    <>
      <SectionHeader
        title="Context management"
        description="Choose what bots carry into a conversation and how much room to leave for replies."
      />

      <div className="space-y-4">
        <BotPreviewStrip selected={previewSlug} onSelect={setPreviewSlug} />

        {error ? (
          <div className="rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-caption text-red-100">
            {error.message}
          </div>
        ) : null}

        {loading ? (
          <div className="flex items-center gap-2 py-6 text-body text-white/60">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading defaults…
          </div>
        ) : (
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4">
              <div className="flex items-center gap-1">
                <h2 className="text-title font-semibold text-white">Global defaults</h2>
                <InfoTip label="About global defaults" roomy text="These apply to every bot. A bot can override most of them on its own page. The marks show where each value comes from. Changes take effect within a few seconds." />
              </div>
              <ProvenanceLegend />
            </div>
            <ContextSettingsList
              scope={{ type: "global" }}
              schema={schema}
              resolved={resolved}
              onSaved={refetch}
            />
          </div>
        )}
      </div>

      {previewSlug ? (
        <SeedPreviewModal slug={previewSlug} open onClose={() => setPreviewSlug(null)} />
      ) : null}
    </>
  );
}

/** Global effective = override row if present, else the registry default. */
function buildGlobalResolved(
  schema: Record<string, SchemaEntry>,
  globalRes: RuntimeSettingsResponse
): Map<string, ResolvedSetting> {
  const overrides = new Map<string, unknown>();
  for (const s of globalRes.settings ?? []) overrides.set(s.key, s.value);
  const map = new Map<string, ResolvedSetting>();
  for (const key of ALL_CONTEXT_KEYS) {
    if (overrides.has(key)) {
      map.set(key, { value: overrides.get(key), source: "global" });
    } else {
      map.set(key, { value: schema[key]?.default, source: "code_default" });
    }
  }
  return map;
}
