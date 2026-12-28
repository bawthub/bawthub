"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toolsApi, type PromptSummary } from "@/app/tools/api";
import { formatShortTimestamp } from "@/lib/dates";
import { busyClick } from "@/lib/pressFeedback";
import ScopedPromptEditor from "../../prompts/_components/ScopedPromptEditor";
import { getErrorMessage } from "../../prompts/_lib/promptEditor";

/**
 * Registry overrides save independently from the bot profile's save bar.
 * `row` renders it as a one-line expandable row inside the prompt card.
 */
export function BotPromptOverridesSection({ slug, row = false, readOnly = false }: { slug: string; row?: boolean; readOnly?: boolean }) {
  const [rows, setRows] = useState<PromptSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState("");
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    if (!slug.trim()) { setRows([]); setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      const data = await toolsApi.listPromptIndex({ scopeType: "bot", scopeId: slug, includeDefaults: false });
      // Display actual overrides only, never inherited global or code-default rows.
      setRows(data.prompts.filter((item) => item.scope_type === "bot" && item.scope_id === slug)
        .sort((a, b) => a.key.localeCompare(b.key)));
    } catch (reason) {
      setError(getErrorMessage(reason, "Failed to load prompt overrides."));
    } finally { setLoading(false); }
  }, [slug]);

  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  const body = <>
    <p className="text-body text-white/60">Registry prompts customized for this bot.{!readOnly && " Changes save here, independently of the bot profile."}</p>
    {loading ? <p role="status" className="py-3 text-body text-white/50">Loading prompt overrides…</p> : error ? (
      <div role="alert" className="text-body text-red-200">
        {error}{" "}
        <button type="button" onClick={(event) => busyClick(event, () => load())} className="min-h-11 underline focus-visible:ring-2 focus-visible:ring-cyan-300">Retry</button>
      </div>
    ) : rows.length ? (
      <ul className="divide-y divide-white/10 rounded-xl border border-white/10">
        {rows.map((item) => <li key={item.key}>
          <button type="button" onClick={() => setSelectedKey(item.key)}
            className="flex min-h-11 w-full min-w-0 flex-col gap-1 p-3 text-left hover:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300">
            <span className="break-words text-body font-medium text-white/90">{item.title || item.key}</span>
            <code className="break-all text-caption text-white/60">{item.key}</code>
            <span className="text-caption text-cyan-100">Overrides global · {readOnly ? "View" : "View / edit"}</span>
            <span className="break-words text-caption text-white/55">
              Updated {formatShortTimestamp(item.updated_at)} · by {item.updated_by || "unknown"}
            </span>
          </button>
        </li>)}
      </ul>
    ) : <p className="py-3 text-body text-white/50">No prompt overrides. This bot inherits global registry prompts.</p>}
  </>;
  const editor = selectedKey ? <ScopedPromptEditor key={`${slug}:${selectedKey}`} promptKey={selectedKey}
    scopeType="bot" scopeId={slug} readOnly={readOnly} onClose={() => setSelectedKey("")} onChanged={load} /> : null;

  if (row) {
    const status = loading ? "…" : error ? "couldn't load" : rows.length ? String(rows.length) : "none, uses global";
    return <section aria-label="Prompt overrides" className="border-t border-white/10 pt-1">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded px-1 text-left text-caption text-white/55 hover:text-white/75">
        <span>Prompt overrides — {status}</span>
        {open ? <ChevronDown className="h-4 w-4 text-white/35" /> : <ChevronRight className="h-4 w-4 text-white/35" />}
      </button>
      {open && <div className="space-y-3 px-1 pb-1">{body}</div>}
      {editor}
    </section>;
  }
  return <section aria-label="Prompt overrides" className="space-y-3 rounded-lg border border-white/10 bg-black/20 p-3">
    <h2 className="text-caption uppercase tracking-[0.14em] text-white/55">Prompt overrides</h2>
    {body}
    {editor}
  </section>;
}
