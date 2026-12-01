"use client";

import { useCallback, useEffect, useState } from "react";
import { toolsApi, type PromptSummary } from "@/app/tools/api";
import { formatShortTimestamp } from "../../_lib/dates";
import ScopedPromptEditor from "../../prompts/_components/ScopedPromptEditor";
import { getErrorMessage } from "../../prompts/_lib/promptEditor";

/** Registry overrides save independently from the bot profile's Save button. */
export function BotPromptOverridesSection({ slug }: { slug: string }) {
  const [rows, setRows] = useState<PromptSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState("");
  const load = useCallback(async () => {
    if (!slug.trim()) { setRows([]); setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      const data = await toolsApi.listPromptIndex({ scopeType: "bot", scopeId: slug, includeDefaults: false });
      // Display actual overrides only, never inherited global or code-default rows.
      setRows(data.prompts.filter((row) => row.scope_type === "bot" && row.scope_id === slug)
        .sort((a, b) => a.key.localeCompare(b.key)));
    } catch (reason) {
      setError(getErrorMessage(reason, "Failed to load prompt overrides."));
    } finally { setLoading(false); }
  }, [slug]);

  useEffect(() => { queueMicrotask(() => void load()); }, [load]);
  return <section aria-label="Prompt overrides" className="space-y-3 rounded-lg border border-white/10 bg-black/20 p-3">
    <h2 className="text-caption uppercase tracking-[0.14em] text-white/55">Prompt overrides</h2>
    <p className="text-body text-white/60">Registry prompts customized for this bot. Changes save here, independently of the bot profile.</p>
    {loading ? <p role="status" className="py-3 text-body text-white/50">Loading prompt overrides…</p> : error ? (
      <div role="alert" className="text-body text-red-200">
        {error}{" "}
        <button type="button" onClick={() => void load()} className="min-h-11 underline focus-visible:ring-2 focus-visible:ring-cyan-300">Retry</button>
      </div>
    ) : rows.length ? (
      <ul className="divide-y divide-white/10 rounded-xl border border-white/10">
        {rows.map((row) => <li key={row.key}>
          <button type="button" onClick={() => setSelectedKey(row.key)}
            className="flex min-h-11 w-full min-w-0 flex-col gap-1 p-3 text-left hover:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300">
            <span className="break-words text-body font-medium text-white/90">{row.title || row.key}</span>
            <code className="break-all text-caption text-white/60">{row.key}</code>
            <span className="text-caption text-cyan-100">Overrides global · View / edit</span>
            <span className="break-words text-caption text-white/55">
              Updated {formatShortTimestamp(row.updated_at)} · by {row.updated_by || "unknown"}
            </span>
          </button>
        </li>)}
      </ul>
    ) : <p className="py-3 text-body text-white/50">No prompt overrides. This bot inherits global registry prompts.</p>}
    {selectedKey ? <ScopedPromptEditor key={`${slug}:${selectedKey}`} promptKey={selectedKey}
      scopeType="bot" scopeId={slug} onClose={() => setSelectedKey("")} onChanged={load} /> : null}
  </section>;
}
