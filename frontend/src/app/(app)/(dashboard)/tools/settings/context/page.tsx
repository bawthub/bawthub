"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import type { RuntimeSettingsResponse } from "@/lib/api-types";
import { GLOBAL_SETTINGS, useConfigSchema, useRuntimeSettings } from "@/app/tools/runtimeSettings";
import SectionHeader from "../_components/SectionHeader";
import BotPreviewStrip from "./_components/BotPreviewStrip";
import ContextSettingsList, { type ResolvedSetting } from "./_components/ContextSettingsList";
import { ProvenanceLegend } from "./_components/ProvenanceMark";
import SeedPreviewModal from "./_components/SeedPreviewModal";
import InfoTip from "@/app/_components/InfoTip";
import { ALL_CONTEXT_KEYS } from "./_lib/contextModel";
import { ADMIN_ONLY_NOTE, useIsAdmin } from "@/lib/useIsAdmin";
import LoadError from "../../_components/LoadError";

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
  const schemaQuery = useConfigSchema();
  const settingsQuery = useRuntimeSettings(GLOBAL_SETTINGS);
  const isAdmin = useIsAdmin();
  const loading = schemaQuery.isPending || settingsQuery.isPending;
  const ready = Boolean(schemaQuery.data && settingsQuery.data);
  const schema = (schemaQuery.data?.settings ?? {}) as Record<string, SchemaEntry>;
  const resolved = settingsQuery.data ? buildGlobalResolved(schema, settingsQuery.data) : new Map<string, ResolvedSetting>();

  // Bot picker for the live preview.
  const [previewSlug, setPreviewSlug] = useState<string | null>(null);

  return (
    <>
      <SectionHeader
        title="Context management"
        description={isAdmin ? "Choose what bots carry into a conversation and how much room to leave for replies."
          : `What bots carry into a conversation and how much room is left for replies. ${ADMIN_ONLY_NOTE}`}
      />

      <div className="space-y-4">
        <BotPreviewStrip selected={previewSlug} onSelect={setPreviewSlug} />

        <LoadError what="Context settings" kept="settings" load={{
          error: schemaQuery.error ?? settingsQuery.error,
          data: ready || null,
          isFetching: schemaQuery.isFetching || settingsQuery.isFetching,
          refetch: () => Promise.all([schemaQuery.refetch(), settingsQuery.refetch()]),
        }} />

        {loading ? (
          <div className="flex items-center gap-2 py-6 text-body text-white/60">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading defaults…
          </div>
        ) : !ready ? null : (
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
              readOnly={!isAdmin}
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
