"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Eye, Layers } from "lucide-react";
import {
  toolsApi,
  type ConfigSchemaResponse,
  type ContextSeedResponse,
} from "@/app/tools/api";
import ContextSettingsList from "./_components/ContextSettingsList";
import BudgetBreakdown, { BOUNDED_CONTEXT_KEYS } from "./_components/BudgetBreakdown";
import SeedPreviewModal from "./_components/SeedPreviewModal";
import { buildResolvedFromBot, type ResolvedSetting } from "./_lib/contextModel";
import { loadContextSeed } from "./_lib/contextSeed";

interface SchemaEntry {
  label?: string;
  help?: string;
  default?: unknown;
  type?: string;
}

/**
 * Embeddable per-bot context panel (TASK-620). Drop-in for the bots page: the
 * comprehensive, clearly-marked context surface for ONE bot — every setting's
 * effective value with a default-vs-override badge, inline override/reset, the
 * calculated budget picture, and a one-click "/new" seed preview.
 *
 * Self-contained (own fetches + refetch) so it adds only a single render call
 * to the bots-page monolith rather than landing feature logic in it.
 */
export default function BotContextPanel({ slug, hideKeys }: { slug: string; hideKeys?: readonly string[] }) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const { data, isFetching: loading, error, refetch } = useQuery({
    queryKey: ["bot-context", slug],
    enabled: Boolean(slug),
    queryFn: async () => {
      const [schemaRes, eff, { seed, seedError }] = await Promise.all([
        toolsApi.getConfigSchema(),
        toolsApi.getEffectiveConfig(slug),
        loadContextSeed(() => toolsApi.getContextSeed(slug)),
      ]);
      return {
        schema: ((schemaRes as ConfigSchemaResponse).settings ?? {}) as Record<string, SchemaEntry>,
        resolved: buildResolvedFromBot(eff, seed),
        seed,
        seedError,
      };
    },
  });
  const schema = data?.schema ?? {};
  const resolved = data?.resolved ?? new Map<string, ResolvedSetting>();
  const seed: ContextSeedResponse | null = data?.seed ?? null;
  const seedError = data?.seedError ?? null;

  if (!slug) return null;

  return (
    <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-3 sm:p-4">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-cyan-300" />
          <div>
            <h2 className="text-body font-semibold text-white/90">Context management</h2>
            <p className="text-caption text-white/45">
              What this bot carries into every turn — defaults, overrides, and budget.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {loading ? <Loader2 className="h-4 w-4 animate-spin text-white/50" /> : null}
          <button
            type="button"
            onClick={() => setPreviewOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-cyan-300/30 bg-cyan-400/10 px-3 py-1.5 text-caption font-medium text-cyan-100 transition hover:bg-cyan-400/15"
          >
            <Eye className="h-3.5 w-3.5" /> Preview /new
          </button>
        </div>
      </header>

      {error ? (
        <div className="mb-3 rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-caption text-red-100">
          {error.message}
        </div>
      ) : null}

      {seedError ? (
        <div className="mb-3 rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-caption text-red-100">
          Context seed unavailable: {seedError}
        </div>
      ) : null}

      {seed ? (
        <div className="mb-3">
          <BudgetBreakdown key={slug} seed={seed} editor={{ scope: { type: "bot", slug }, resolved, onSaved: refetch }} />
        </div>
      ) : null}

      <ContextSettingsList
        scope={{ type: "bot", slug }}
        schema={schema}
        resolved={resolved}
        onSaved={refetch}
        hideKeys={seed?.sizing ? [...(hideKeys ?? []), ...BOUNDED_CONTEXT_KEYS] : hideKeys}
      />

      <SeedPreviewModal slug={slug} open={previewOpen} onClose={() => setPreviewOpen(false)} />
    </section>
  );
}
