"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Plus, RotateCcw, Search } from "lucide-react";
import { isLikelyMobile } from "@/app/likelyMobile";
import { FormSheet, Notice } from "@/lib/ui";
import type { CatalogServer, CatalogTool, ListTarget } from "./api";
import { indexCatalog, matches, mostLookedUp, number, plural, sentence } from "./model";
import { useToolCatalog } from "./useReadyTools";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70";

/**
 * Pick tools for one bot, a tag or a default (TASK-4141). It holds no list of
 * its own: the caller applies each tick, so a tick never closes, scrolls or
 * resizes it.
 */
export function ToolPicker({ target, title, tally, footer, picked, locked, full, noteFor, heading, first, pickedWord, onToggle, onClose }: {
  target: ListTarget;
  title: string;
  /** The line under the title: what this list reaches and costs. */
  tally: ReactNode;
  /** Always present, so a message in it never moves the list. */
  footer: ReactNode;
  picked: readonly string[];
  /** Ticked and fixed: every bot this list reaches has these already. */
  locked?: readonly string[];
  /** No room for another. */
  full: boolean;
  /** Where a tool comes from, when that says more than what it does. */
  noteFor?: (name: string) => string | null;
  /** Over the tools offered first. */
  heading: string;
  /** Tools to offer first, instead of the most looked-up ones. */
  first?: readonly string[];
  pickedWord: string;
  onToggle: (name: string, on: boolean) => void;
  onClose: () => void;
}) {
  const catalog = useToolCatalog(target);
  const [query, setQuery] = useState("");
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const listRef = useRef<HTMLDivElement>(null);
  const index = useMemo(() => indexCatalog(catalog.data), [catalog.data]);
  // Set once per opening, so a ticked tool keeps its place.
  const [top, setTop] = useState<readonly string[] | null>(first ?? null);
  if (!top && catalog.data) setTop(mostLookedUp(catalog.data, (name) => picked.includes(name) || !!locked?.includes(name)));

  const servers = catalog.data?.servers ?? [];
  const searching = query.trim() !== "";
  const shown = servers.map((server) => ({ server, tools: server.tools.filter((tool) => matches(tool, query)) }));
  const offered = searching ? [] : (top ?? []).flatMap((name) => index.get(name) ?? []);

  const row = (tool: CatalogTool, server: CatalogServer, asLookup: boolean) => {
    const fixed = !!locked?.includes(tool.name);
    const on = fixed || picked.includes(tool.name);
    const lookedUp = asLookup && tool.lookups > 0
      ? `Looked up ${tool.lookups === 1 ? "once" : `${number(tool.lookups)} times`}${servers.length > 1 ? ` · ${server.name}` : ""}` : null;
    return (
      <li key={tool.name}>
        <button type="button" data-pick={tool.name} aria-pressed={on} title={tool.name} disabled={fixed || (!on && full)}
          onClick={() => onToggle(tool.name, !on)}
          className={`flex min-h-11 w-full items-center gap-3 rounded px-2 py-1.5 text-left transition-colors enabled:hover:bg-white/[0.06] disabled:opacity-40 ${FOCUS}`}>
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${on ? "border-emerald-300/40 bg-emerald-400/15 text-emerald-200" : "border-white/10 bg-white/[0.04] text-white/60"}`}>
            {on ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Plus className="h-3.5 w-3.5" aria-hidden />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body text-white/85">{tool.title}</span>
            <span className="block text-caption text-white/60">{fixed ? "In the default list already" : noteFor?.(tool.name) ?? catalog.data?.off[tool.name] ?? lookedUp ?? tool.summary}</span>
          </span>
          <span title="Tokens it adds to every message" className="shrink-0 font-mono text-caption text-white/60 tabular-nums">≈{number(tool.tokens)}</span>
        </button>
      </li>
    );
  };

  const retry = (
    <button type="button" disabled={catalog.isFetching} onClick={() => void catalog.refetch()}
      className={`inline-flex min-h-11 items-center gap-1.5 rounded-md border border-amber-300/30 px-3 text-caption font-medium text-amber-100 hover:bg-amber-300/10 disabled:opacity-60 ${FOCUS}`}>
      <RotateCcw className={`h-3.5 w-3.5 ${catalog.isFetching ? "animate-spin" : ""}`} aria-hidden />{catalog.isFetching ? "Trying…" : "Try again"}
    </button>
  );
  const silent = (key: string, name: string, why: string | null) => (
    <Notice key={key} tone="warning" live title={`${name} isn’t working right now`} action={retry}>
      {why ? `${sentence(why)} ` : ""}Tools already picked stay on the list.
    </Notice>
  );

  return (
    // Above the live-events ticker and the tag dialog, which also sit at this layer; the later one is on top.
    <FormSheet title={title} keyboardViewport onClose={onClose}
      description={<span data-tally className="block text-white/65">{tally}</span>}
      toolbar={
        <label className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/30 px-3 focus-within:border-cyan-300/50">
          <Search className="h-4 w-4 shrink-0 text-white/40" aria-hidden />
          <input value={query} placeholder="Search tools" aria-label="Search tools" autoFocus={!isLikelyMobile()}
            onChange={(event) => { setQuery(event.target.value); listRef.current?.parentElement?.scrollTo({ top: 0 }); }}
            className="min-h-11 w-full bg-transparent text-reading text-white/85 placeholder:text-white/45 focus:outline-none" />
        </label>
      }
      // A set height: searching or folding must not move the search box.
      bodyClassName="h-[80dvh] shrink p-3 sm:h-[38rem] sm:p-5"
      footer={footer}>
      <div ref={listRef} className="@container min-w-[min(46rem,calc(100vw-5rem))] space-y-3">
        {catalog.isPending ? <p className="px-2 text-body text-white/60">Asking for the tools…</p>
          : catalog.error ? silent("all", "The tool list", null)
          : catalog.data && !catalog.data.supported ? <p className="px-2 text-body text-white/65">{catalog.data.reason}</p> : null}
        {offered.length > 0 && (
          <div className="space-y-1">
            <p className="px-2 text-caption font-medium text-white/60">{heading}{first ? "" : ` · last ${catalog.data?.lookup_days} days`}</p>
            <ul className="@[36rem]:grid @[36rem]:grid-cols-2 @[36rem]:gap-x-2">{offered.map(({ tool, server }) => row(tool, server, !first))}</ul>
          </div>
        )}
        {shown.map(({ server, tools }) => {
          if (server.status === "unavailable") return silent(server.id, server.name, server.reason);
          if (searching && !tools.length) return null;
          const open = searching || (folds[server.id] ?? servers.length === 1);
          const count = server.tools.filter((t) => picked.includes(t.name)).length;
          return (
            <div key={server.id} className="overflow-hidden rounded-xl border border-white/10">
              <button type="button" aria-expanded={open} disabled={searching} onClick={() => setFolds((f) => ({ ...f, [server.id]: !open }))}
                className="flex min-h-11 w-full items-center gap-2.5 bg-white/[0.03] px-3 text-left enabled:hover:bg-white/[0.055] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300">
                <b className="text-body font-semibold text-white">{server.name}</b>
                <span className="min-w-0 flex-1 truncate text-caption text-white/60">
                  {searching ? `${tools.length} ${tools.length === 1 ? "match" : "matches"}` : `${plural(server.tools.length, "tool")}${count ? ` · ${count} ${pickedWord}` : ""}`}
                </span>
                <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 text-white/60 transition-transform ${open ? "rotate-180" : ""}`} />
              </button>
              {open && (<>
                {server.warning && <p className="border-t border-white/10 px-3 py-2 text-caption text-amber-200">{server.warning}</p>}
                <ul className="border-t border-white/10 p-1 @[36rem]:grid @[36rem]:grid-cols-2 @[36rem]:gap-x-2">{tools.map((tool) => row(tool, server, false))}</ul>
              </>)}
            </div>
          );
        })}
        {searching && catalog.data && !shown.some((s) => s.tools.length) && <p className="px-2 text-body text-white/60">No tools match “{query.trim()}”.</p>}
      </div>
    </FormSheet>
  );
}
