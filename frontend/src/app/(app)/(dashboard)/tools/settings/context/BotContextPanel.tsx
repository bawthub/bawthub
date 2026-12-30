"use client";

import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toolsApi, type ConfigSchemaResponse } from "@/app/tools/api";
import ContextSettingsList from "./_components/ContextSettingsList";
import BudgetBreakdown from "./_components/BudgetBreakdown";
import { CONTEXT_SIZES } from "./_components/ContextSection";
import { ProvenanceLegend } from "./_components/ProvenanceMark";
import { buildResolvedFromBot, type ResolvedSetting } from "./_lib/contextModel";
import { loadContextSeed } from "./_lib/contextSeed";
import { ADMIN_ONLY_NOTE, useAdminCheck } from "@/lib/useIsAdmin";
import { Notice } from "@/lib/ui/Notice";

interface SchemaEntry {
  label?: string;
  help?: string;
  default?: unknown;
  type?: string;
}

/**
 * Everything one bot carries into a conversation (TASK-620): every setting's
 * effective value and where it comes from, with inline override and reset, and
 * the calculated budget. `included` is the page's own rows for section 1, which
 * save with the bot form; every other row here saves at once.
 */
export default function BotContextPanel({ slug, name, included, adminOnlyNote = ADMIN_ONLY_NOTE, children }: {
  slug: string;
  name: string;
  included: ReactNode;
  /** Said to someone who isn't an admin; the page's own sections may still be theirs to edit. */
  adminOnlyNote?: string;
  /** Full-width sections below the settings. */
  children?: ReactNode;
}) {
  const { isAdmin, checked } = useAdminCheck();
  const { data, isFetching: loading, error, refetch } = useQuery({
    queryKey: ["bot-context", slug, isAdmin],
    enabled: checked && Boolean(slug),
    queryFn: async () => {
      const [schemaRes, eff, { seed, seedError }] = await Promise.all([
        toolsApi.getConfigSchema(),
        isAdmin ? toolsApi.getEffectiveConfig(slug) : null,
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
  const resolved = data?.resolved ?? new Map<string, ResolvedSetting>();
  const seed = data?.seed;
  const problem = data?.seedError ? `Context budget unavailable: ${data.seedError}`
    : seed?.unavailable ? seed.reason || "This bot's model can't be resolved, so there is no budget to show." : null;

  if (!slug) return null;

  return (
    <section aria-labelledby="bot-context-title" className="@container">
      <div className={`flex flex-col gap-[var(--gap)] ${CONTEXT_SIZES}`}>
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
          <div className="flex items-center gap-2">
            <h2 id="bot-context-title" className="text-title font-semibold text-white">Context</h2>
            {loading ? <Loader2 aria-label="Loading context" className="h-4 w-4 animate-spin text-white/50" /> : null}
          </div>
          <ProvenanceLegend botName={name} />
          {!isAdmin && <p className="basis-full text-body text-white/60">{adminOnlyNote}</p>}
        </div>

        {error ? (
          <Notice tone="error" size="sm">
            {error.message}
          </Notice>
        ) : null}

        <ContextSettingsList
          scope={{ type: "bot", slug }}
          botName={name}
          schema={data?.schema ?? {}}
          resolved={resolved}
          readOnly={!isAdmin}
          onSaved={refetch}
          included={included}
          // The calculated budget already shows the reply reserve.
          hideKeys={seed && !problem ? ["request_output_reserve"] : undefined}
          budget={problem
            ? <p role="alert" className="bg-amber-500/10 px-[var(--pad)] py-3 text-caption text-amber-100">{problem}</p>
            : seed ? <BudgetBreakdown seed={seed} reserve={resolved.get("request_output_reserve")} /> : null}
        />

        {children}
      </div>
    </section>
  );
}
