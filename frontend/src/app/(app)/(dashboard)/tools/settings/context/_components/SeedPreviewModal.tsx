"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PopupShell } from "@/lib/ui";
import { X, Copy, Check, Loader2, FileJson, List, SlidersHorizontal, ListChecks, ChevronDown } from "lucide-react";
import {
  toolsApi,
  type ContextSeedResponse,
  type ConfigSchemaResponse,
} from "@/app/tools/api";
import BudgetBreakdown from "./BudgetBreakdown";
import ContextSettingsList from "./ContextSettingsList";
import { buildResolvedFromBot, type ResolvedSetting } from "../_lib/contextModel";
import { loadContextSeed } from "../_lib/contextSeed";

interface SchemaEntry {
  label?: string;
  help?: string;
  default?: unknown;
  type?: string;
}

type WorkingMemorySection = NonNullable<ContextSeedResponse["working_memory"]>;

function workingMemorySummary(memory: WorkingMemorySection): string {
  if (memory.state === "unavailable") return "couldn't be loaded";
  if (!memory.items) return "empty";
  const tokens = memory.tokens >= 1000 ? `${(memory.tokens / 1000).toFixed(1)}k` : String(memory.tokens);
  return `${memory.items} item${memory.items === 1 ? "" : "s"} · ~${tokens} tokens`;
}

/** TASK-2892: the working-memory section the fresh session's system prompt carries. */
function WorkingMemoryPreview({ memory }: { memory: WorkingMemorySection }) {
  return (
    <details className="group rounded-xl border border-white/10 bg-white/[0.02] p-2.5" data-testid="seed-working-memory">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5">
        <ListChecks className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
        <h3 className="text-caption font-semibold uppercase tracking-wide text-white/70">Working memory</h3>
        <span className="ml-auto text-caption text-white/50">{workingMemorySummary(memory)}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-white/40 transition group-open:rotate-180" />
      </summary>
      <pre className="mt-2 max-h-[45vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-white/10 bg-slate-950/60 p-2 font-mono text-caption leading-relaxed text-white/75">
        {memory.text}
      </pre>
    </details>
  );
}

/**
 * "Preview /new" (TASK-620). Shows the EXACT context payload a fresh `/new`
 * session will assemble for this bot — the same build_context_seed the live
 * dispatch injects — AND lets you edit this bot's context overrides inline.
 * Editing a value re-runs the seed so the budget + preview update live.
 */
export default function SeedPreviewModal({
  slug,
  open,
  onClose,
  hideKeys = [],
}: {
  slug: string;
  /** Settings the page underneath edits itself. */
  hideKeys?: readonly string[];
  open: boolean;
  onClose: () => void;
}) {
  const { data: preview, isPending: loading, error, refetch } = useQuery({
    queryKey: ["context-seed-preview", slug],
    enabled: open && Boolean(slug),
    queryFn: async () => {
      const [schemaRes, eff, { seed: data, seedError }] = await Promise.all([
        toolsApi.getConfigSchema(),
        toolsApi.getEffectiveConfig(slug),
        loadContextSeed(() => toolsApi.getContextSeed(slug)),
      ]);
      return {
        schema: ((schemaRes as ConfigSchemaResponse).settings ?? {}) as Record<string, SchemaEntry>,
        resolved: buildResolvedFromBot(eff, data),
        data,
        seedError,
      };
    },
  });
  const data: ContextSeedResponse | null = preview?.data ?? null;
  const seedError = preview?.seedError ?? null;
  const schema = preview?.schema ?? {};
  const resolved = preview?.resolved ?? new Map<string, ResolvedSetting>();
  const [view, setView] = useState<"messages" | "json">("messages");
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const raw = data ? JSON.stringify(data, null, 2) : "";

  function copyRaw() {
    if (!raw) return;
    void navigator.clipboard.writeText(raw).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <PopupShell onClose={onClose} label="Context seed preview" zClassName="z-[60]"
      overlayClassName="bg-slate-950/75 backdrop-blur-sm"
      dataAttribute="seed-preview"
    >
        <header className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
          <div className="flex items-center gap-2">
            <FileJson className="h-4 w-4 text-cyan-300" />
            <div>
              <p className="text-caption font-medium text-white/85">Preview: /new context</p>
              <p className="text-caption text-white/40">{slug} — exactly what a fresh session receives</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-white/10 bg-white/5 text-white/55 hover:bg-white/10"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading ? (
            <div className="flex items-center gap-2 py-10 text-body text-white/60">
              <Loader2 className="h-4 w-4 animate-spin" /> Assembling seed…
            </div>
          ) : error ? (
            <div className="rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-caption text-red-100">
              {error.message}
            </div>
          ) : (
            <div className="space-y-3">
              {seedError ? (
                <div className="rounded-xl border border-red-400/25 bg-red-500/10 px-3 py-2 text-caption text-red-100">
                  Context seed unavailable: {seedError}
                </div>
              ) : null}
              {data?.unavailable ? (
                <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2.5 text-caption text-amber-100">
                  <p className="font-medium">Seed not previewable for this bot.</p>
                  <p className="mt-1 text-amber-100/70">
                    {data.reason || "This bot's model can't be resolved for a /new seed."}
                  </p>
                  <p className="mt-1 text-amber-100/50">
                    You can still adjust its context overrides below.
                  </p>
                </div>
              ) : data ? (
                <div className="@container overflow-hidden rounded-xl border border-white/10">
                  <BudgetBreakdown seed={data} reserve={resolved.get("request_output_reserve")} />
                </div>
              ) : null}

              {/* Editable per-bot overrides — saving re-runs the seed so the
                  budget + preview above update live. */}
              <div className="rounded-xl border border-white/10 bg-white/[0.02] p-2.5">
                <div className="mb-2 flex items-center gap-1.5">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-cyan-300" />
                  <h3 className="text-caption font-semibold uppercase tracking-wide text-white/70">
                    Edit this bot&apos;s context
                  </h3>
                </div>
                <ContextSettingsList
                  scope={{ type: "bot", slug }}
                  schema={schema}
                  resolved={resolved}
                  onSaved={refetch}
                  hideKeys={data && !data.unavailable ? [...hideKeys, "request_output_reserve"] : hideKeys}
                />
              </div>

              {data?.working_memory ? <WorkingMemoryPreview memory={data.working_memory} /> : null}

              {data && !data.unavailable ? (
              <>
              {/* View toggle */}
              <div className="tab-menu-track flex items-center gap-1 rounded-lg border border-white/10 p-0.5 text-caption">
                <button
                  type="button"
                  onClick={() => setView("messages")}
                  className={`flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 transition ${
                    view === "messages" ? "bg-white/10 text-white/90" : "text-white/50 hover:text-white/75"
                  }`}
                >
                  <List className="h-3 w-3" /> Messages ({data.messages.length})
                </button>
                <button
                  type="button"
                  onClick={() => setView("json")}
                  className={`flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 transition ${
                    view === "json" ? "bg-white/10 text-white/90" : "text-white/50 hover:text-white/75"
                  }`}
                >
                  <FileJson className="h-3 w-3" /> Raw JSON
                </button>
              </div>

              {view === "messages" ? (
                data.messages.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-white/15 bg-white/[0.02] px-3 py-6 text-center text-caption text-white/45">
                    Empty seed — nothing would be injected on /new (scope may be
                    &quot;none&quot;, or this bot has no history yet).
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {data.messages.map((m, i) => (
                      <li
                        key={i}
                        className="rounded-lg border border-white/10 bg-white/[0.02] p-2"
                      >
                        <div className="mb-1 flex items-center gap-2">
                          <span
                            className={`rounded px-1.5 py-px text-caption font-medium uppercase tracking-wide ${
                              m.role === "summary"
                                ? "bg-violet-500/15 text-violet-200/80"
                                : m.role === "user"
                                  ? "bg-sky-500/15 text-sky-200/80"
                                  : "bg-emerald-500/15 text-emerald-200/80"
                            }`}
                          >
                            {m.role}
                          </span>
                          {m.timestamp ? (
                            <span className="font-mono text-caption text-white/35">
                              {new Date(m.timestamp * 1000).toLocaleString()}
                            </span>
                          ) : null}
                        </div>
                        <p className="whitespace-pre-wrap break-words font-mono text-caption leading-relaxed text-white/75">
                          {m.content.length > 600 ? `${m.content.slice(0, 600)}…` : m.content}
                        </p>
                      </li>
                    ))}
                  </ul>
                )
              ) : (
                <div className="relative">
                  <button
                    type="button"
                    onClick={copyRaw}
                    className="absolute right-2 top-2 flex items-center gap-1 rounded-md border border-white/10 bg-slate-800/80 px-2 py-1 text-caption text-white/60 hover:text-white/90"
                  >
                    {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copied ? "Copied" : "Copy"}
                  </button>
                  <pre className="max-h-[45vh] overflow-auto rounded-xl border border-white/10 bg-slate-950/60 p-3 font-mono text-caption leading-relaxed text-white/75">
                    {raw}
                  </pre>
                </div>
              )}
              </>
              ) : null}
            </div>
          )}
        </div>
    </PopupShell>
  );
}
