"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toolsApi, type ConfigSchemaResponse, type RuntimeSettingsResponse } from "@/app/tools/api";
import { isAgentBot, useBots } from "@/lib/useBots";
import { BotGroupLabel, BotTile } from "@/app/_components/BotTile";
import { useBotColors } from "@/app/chat/useBotColors";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { getPalette } from "@/lib/botColorUtils";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import SectionHeader from "../_components/SectionHeader";
import ContextSettingsList, { type ResolvedSetting } from "./_components/ContextSettingsList";
import SeedPreviewModal from "./_components/SeedPreviewModal";
import InfoTip from "@/app/_components/InfoTip";
import { ALL_CONTEXT_KEYS } from "./_lib/contextModel";
import { wheelScrollsSidewaysRef } from "@/lib/ui/wheelScrollsSideways";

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
  const { bots } = useBots();
  const colorMap = useBotColors();
  const streamingBotIds = useStreamingBotIds();
  const botOrder = useBotOrder();
  // Chat bots first, then agents, each in saved order with its CHAT / AGENTS label.
  const botGroups = useMemo(() => {
    const ordered = sortBySavedOrder(bots, botOrder);
    return [
      { label: "Chat", bots: ordered.filter((b) => !isAgentBot(b)) },
      { label: "Agents", bots: ordered.filter(isAgentBot) },
    ].filter((g) => g.bots.length > 0);
  }, [bots, botOrder]);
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
        description="How every bot decides what to carry into a turn — the ladder, the defaults, and the budget."
      />

      <div className="space-y-4">
        {/* Live preview picker */}
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3 sm:p-4">
          <div className="flex items-center gap-1.5">
            <h2 className="text-caption font-semibold uppercase tracking-wide text-white/45">
              Preview a bot&apos;s /new context
            </h2>
            <InfoTip text="The exact payload — budget, summaries, recent messages — a fresh session would receive. Pick a bot to see it and edit its overrides." />
          </div>
          <div ref={wheelScrollsSidewaysRef} className="mt-2 flex gap-2 overflow-x-auto scrollbar-hide px-0.5 py-1.5">
            {botGroups.length === 0 ? (
              <span className="text-caption text-white/40">Loading bots…</span>
            ) : (
              botGroups.flatMap((group) => [
                <BotGroupLabel key={`label-${group.label}`} label={group.label} />,
                ...group.bots.map((bot) => (
                <BotTile
                  key={bot.slug}
                  avatar={bot.avatar}
                  avatarRender={bot.avatar_render}
                  name={bot.name || bot.slug}
                  palette={getPalette(colorMap, bot.color)}
                  isSelected={previewSlug === bot.slug}
                  status={{ busy: streamingBotIds.has(bot.slug) }}
                  onSelect={() => setPreviewSlug(bot.slug)}
                />
                )),
              ])
            )}
          </div>
        </div>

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
            <div className="mb-2 flex items-center gap-1.5 px-1">
              <h2 className="text-caption font-semibold text-white/70">Global defaults</h2>
              <InfoTip text="Baseline for every bot. Any bot can override each knob on its own page — overrides show an emerald badge. Changes hot-read within ~5s." />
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
