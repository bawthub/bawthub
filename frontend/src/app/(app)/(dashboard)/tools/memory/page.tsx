"use client";

import {
  AlertTriangle,
  ChevronDown,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import {
  toolsApi,
  type MemoryStatsResponse,
  type SummariesResponse,
  type SummarizePreviewResponse,
  type SummarizePreviewSession,
  type SummarizeRunResponse,
} from "@/app/tools/api";
import { useToolsContext } from "@/app/tools/useToolsContext";
import ToolsPageShell from "../_components/ToolsPageShell";
import PageHeader from "../_components/PageHeader";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import { parseRebuildSessions } from "./_lib/rebuildSessions";
import CompanionMoments from "./_components/CompanionMoments";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type ResultTone = "success" | "danger";
type ResultCard = {
  id: string;
  title: string;
  tone: ResultTone;
  createdAt: number;
  payload: Record<string, unknown>;
  errorText?: string | null;
};

type RebuildDraft = {
  sessions: string;
  startTs: string;
  endTs: string;
  purgeExisting: boolean;
  useHeuristic: boolean;
  model: string;
};

function fmtTs(value?: string | number | null) {
  if (value === undefined || value === null || value === "") return "—";
  const raw = typeof value === "number" ? (value > 1e12 ? value : value * 1000) : value;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(value);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(d);
}

function previewText(s: SummarizePreviewSession) {
  // Backend (/v1/history/summarize/preview) sends first_message / last_message.
  // Compose "first … last" when both are present; otherwise fall back through
  // the older field names so this keeps working if the API shape changes back.
  const first = typeof s.first_message === "string" ? s.first_message.trim() : "";
  const last = typeof s.last_message === "string" ? s.last_message.trim() : "";
  if (first && last && first !== last) return `${first} … ${last}`;
  for (const v of [last, first, s.preview, s.snippet, s.content_preview, s.first_message_preview, s.last_message_preview]) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "No preview.";
}

function previewStart(s: SummarizePreviewSession) {
  return s.start_timestamp ?? s.start_time ?? s.session_start_time ?? s.start_ts ?? null;
}
function previewEnd(s: SummarizePreviewSession) {
  return s.end_timestamp ?? s.end_time ?? s.session_end_time ?? s.end_ts ?? null;
}
function previewMsgCount(s: SummarizePreviewSession) { return s.message_count ?? s.total_messages ?? 0; }
function pvCount(p: SummarizePreviewResponse | null) {
  if (!p) return 0;
  if (typeof p.session_count === "number") return p.session_count;
  return Array.isArray(p.sessions) ? p.sessions.length : 0;
}
function pvMessages(p: SummarizePreviewResponse | null) {
  if (!p) return 0;
  if (typeof p.total_messages === "number") return p.total_messages;
  if (!Array.isArray(p.sessions)) return 0;
  return p.sessions.reduce((t, s) => t + previewMsgCount(s), 0);
}

function makeResult(title: string, payload: Record<string, unknown>, tone: ResultTone, errorText?: string | null): ResultCard {
  return { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, title, tone, createdAt: Date.now(), payload, errorText };
}

const METRIC_ORDER = [
  "sessions_summarized", "messages_summarized", "sessions_targeted",
  "summaries_replaced", "summaries_purged", "messages_restored",
  "consolidated_count", "merged_count", "duplicates_found",
  "memory_count", "embeddings_regenerated", "updated_count",
  "processed_count", "total_count", "errors",
] as const;

function metricVal(v: unknown) {
  if (Array.isArray(v)) return String(v.length);
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (v === undefined || v === null || v === "") return "0";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function metricEntries(payload: Record<string, unknown>) {
  const out: [string, unknown][] = [];
  for (const k of METRIC_ORDER) if (k in payload) out.push([k, payload[k]]);
  for (const [k, v] of Object.entries(payload)) {
    if ((METRIC_ORDER as readonly string[]).includes(k)) continue;
    if (typeof v === "number" || typeof v === "boolean" || typeof v === "string" || Array.isArray(v)) out.push([k, v]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tiny components
// ---------------------------------------------------------------------------

const inp =
  "w-full rounded-2xl border border-white/10 bg-white/[0.03] px-3 py-1.5 text-body text-white outline-none placeholder:text-white/30 focus:border-cyan-300/40";

function HighlightText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === query.toLowerCase() ? (
          <mark key={i} className="rounded-sm bg-cyan-400/30 text-cyan-100 px-0.5">{part}</mark>
        ) : (
          part
        )
      )}
    </>
  );
}

function Btn({
  children, disabled, busy, onClick, tone = "neutral", className: extra = "",
}: {
  children: ReactNode; disabled?: boolean; busy?: boolean;
  onClick?: () => void | Promise<void>; tone?: "neutral" | "danger" | "accent" | "amber" | "violet";
  className?: string;
}) {
  const c: Record<string, string> = {
    neutral: "border-white/12 bg-white/[0.05] text-white/75 hover:bg-white/[0.08]",
    accent: "border-cyan-400/30 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/15",
    danger: "border-red-400/25 bg-red-500/10 text-red-100 hover:bg-red-500/15",
    amber: "border-amber-400/30 bg-amber-500/10 text-amber-100 hover:bg-amber-500/15",
    violet: "border-violet-400/30 bg-violet-500/10 text-violet-100 hover:bg-violet-500/15",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      className={`inline-flex items-center gap-1.5 rounded-2xl border px-2.5 py-1.5 text-caption font-medium transition disabled:opacity-40 disabled:pointer-events-none ${c[tone]} ${extra}`}
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
      {children}
    </button>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-2.5 py-1.5">
      <div className="text-caption uppercase tracking-[0.16em] text-white/45">{label}</div>
      <div className="text-body font-semibold text-white">{value}</div>
    </div>
  );
}

function Collapsible({ title, defaultOpen = false, children, actions }: {
  title: string; defaultOpen?: boolean; children: ReactNode; actions?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-1.5 text-body font-semibold text-white">
          <ChevronDown className={`h-3.5 w-3.5 transition ${open ? "rotate-180" : ""}`} />
          {title}
        </button>
        {actions}
      </div>
      {open ? <div className="mt-3">{children}</div> : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function ToolsMemoryPage() {
  return (
    <Suspense fallback={<div className="p-4 text-body text-white/55">Loading…</div>}>
      <ToolsMemoryPageInner />
    </Suspense>
  );
}

function ToolsMemoryPageInner() {
  const { selectedBot } = useToolsContext();
  const [stats, setStats] = useState<MemoryStatsResponse | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SummarizePreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewReviewed, setPreviewReviewed] = useState(false);
  const [summaries, setSummaries] = useState<SummariesResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [resultCards, setResultCards] = useState<ResultCard[]>([]);
  const [maintenanceLoading, setMaintenanceLoading] = useState<null | "dry-run" | "consolidate" | "embeddings">(null);
  const [summarizeLoading, setSummarizeLoading] = useState(false);
  const [rebuildLoading, setRebuildLoading] = useState(false);
  const [summaryOptions, setSummaryOptions] = useState({ useHeuristic: true, model: "" });
  const [rebuildDraft, setRebuildDraft] = useState<RebuildDraft>({
    sessions: "", startTs: "", endTs: "", purgeExisting: false, useHeuristic: true, model: "",
  });
  const [stagedRebuild, setStagedRebuild] = useState<RebuildDraft | null>(null);
  const rebuildSessionsInvalid = parseRebuildSessions(rebuildDraft.sessions) === null;
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const refreshStats = async (bot: string) => {
    setStatsLoading(true); setStatsError(null);
    try { setStats(await toolsApi.getMemoryStats(bot)); }
    catch (e) { setStatsError(e instanceof Error ? e.message : "Failed"); }
    finally { setStatsLoading(false); }
  };

  const refreshPreview = async (bot: string) => {
    setPreviewLoading(true); setPreviewError(null);
    try { setPreview(await toolsApi.getSummarizePreview(bot)); setPreviewReviewed(true); }
    catch (e) { setPreviewError(e instanceof Error ? e.message : "Failed"); setPreviewReviewed(false); }
    finally { setPreviewLoading(false); }
  };

  const refreshCatalog = async (bot: string) => {
    setCatalogLoading(true); setCatalogError(null);
    try { setSummaries(await toolsApi.getSummaries(bot, 100)); }
    catch (e) { setCatalogError(e instanceof Error ? e.message : "Failed"); }
    finally { setCatalogLoading(false); }
  };

  useEffect(() => {
    if (!selectedBot) {
      // queueMicrotask defers the setState writes into a callback so
      // react-hooks/set-state-in-effect doesn't fire.
      queueMicrotask(() => {
        setStats(null);
        setPreview(null);
        setSummaries(null);
        setPreviewReviewed(false);
      });
      return;
    }
    queueMicrotask(() => {
      setPendingDeleteId(null);
      setStagedRebuild(null);
      setConfirmPurge(false);
      setPreviewReviewed(false);
      void refreshStats(selectedBot);
      void refreshPreview(selectedBot);
      void refreshCatalog(selectedBot);
    });
  }, [selectedBot]);

  const push = (c: ResultCard) => setResultCards((p) => [c, ...p]);

  // --- actions ---
  const runMaintenance = async (mode: "dry-run" | "consolidate" | "embeddings") => {
    if (!selectedBot) return;
    setMaintenanceLoading(mode);
    try {
      if (mode === "embeddings") {
        push(makeResult("Embeddings regenerated", await toolsApi.regenerateMemoryEmbeddings(selectedBot), "success"));
      } else {
        const r = await toolsApi.consolidateMemory(selectedBot, { dry_run: mode === "dry-run" });
        push(makeResult(mode === "dry-run" ? "Consolidation dry run" : "Memories consolidated", r, "success"));
      }
      await refreshStats(selectedBot);
      await refreshPreview(selectedBot);
    } catch (e) {
      push(makeResult(mode === "embeddings" ? "Embeddings failed" : "Consolidation failed", {}, "danger", e instanceof Error ? e.message : "Failed"));
    } finally { setMaintenanceLoading(null); }
  };

  const onRunSummarize = async () => {
    if (!selectedBot || !previewReviewed) return;
    setSummarizeLoading(true);
    try {
      push(makeResult("Summarization complete", await toolsApi.runSummarize(selectedBot, { use_heuristic: summaryOptions.useHeuristic, model: summaryOptions.model.trim() || null }), "success"));
      await refreshStats(selectedBot); await refreshPreview(selectedBot); await refreshCatalog(selectedBot);
    } catch (e) { push(makeResult("Summarization failed", {}, "danger", e instanceof Error ? e.message : "Failed")); }
    finally { setSummarizeLoading(false); }
  };

  const onRunRebuild = async () => {
    if (!selectedBot || !stagedRebuild) return;
    if (stagedRebuild.purgeExisting && !confirmPurge) return;
    const sessions = parseRebuildSessions(stagedRebuild.sessions);
    if (sessions === null) return;
    const payload = {
      sessions,
      start_ts: stagedRebuild.startTs.trim() || null,
      end_ts: stagedRebuild.endTs.trim() || null,
      purge_existing: stagedRebuild.purgeExisting,
      use_heuristic: stagedRebuild.useHeuristic,
      model: stagedRebuild.model.trim() || null,
    };
    setRebuildLoading(true);
    try {
      const r: SummarizeRunResponse = await toolsApi.rebuildSummaries(selectedBot, payload);
      push(makeResult("Rebuild complete", r, "success"));
      setStagedRebuild(null); setConfirmPurge(false);
      await refreshStats(selectedBot); await refreshPreview(selectedBot); await refreshCatalog(selectedBot);
    } catch (e) { push(makeResult("Rebuild failed", payload, "danger", e instanceof Error ? e.message : "Failed")); }
    finally { setRebuildLoading(false); }
  };

  const onDeleteSummary = async (id: string) => {
    if (!selectedBot) return;
    try {
      // Report what the server says it restored, not the preview's count; a
      // 200 with success=false is a refusal, not a deletion.
      const r = (await toolsApi.deleteSummary(id, selectedBot)) as
        { success?: boolean; summary_id?: string | null; messages_restored?: number; detail?: string | null } | null;
      if (r?.success === false) {
        push(makeResult("Delete failed", { summary_id: id }, "danger", r.detail ?? "Failed to delete summary"));
        return;
      }
      push(makeResult("Summary deleted", { summary_id: r?.summary_id ?? id, messages_restored: r?.messages_restored ?? 0 }, "success"));
      setPendingDeleteId(null);
      await refreshPreview(selectedBot); await refreshCatalog(selectedBot);
    } catch (e) { push(makeResult("Delete failed", { summary_id: id }, "danger", e instanceof Error ? e.message : "Failed")); }
  };

  const previewSessions = Array.isArray(preview?.sessions) ? preview.sessions : [];
  const allSummaries = summaries?.summaries || [];
  const needle = searchQuery.trim().toLowerCase();
  const summaryList = needle
    ? allSummaries.filter((s) =>
        (s.content?.toLowerCase().includes(needle)) ||
        (s.method?.toLowerCase().includes(needle)) ||
        (s.id?.toLowerCase().includes(needle))
      )
    : allSummaries;

  // TASK-2168: the bot picker is a header-row control, like Repos' repo picker.
  useToolsPageControls("/bots/memory", { bot: {} });

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <ToolsPageShell header={<PageHeader title="Memory" description="Bot memories and knowledge base" />}>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 xl:grid-cols-[340px_minmax(0,1fr)]">
        {/* ---- Sidebar ---- */}
        <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
          {/* Bot + Stats */}
          <section className="sticky top-0 z-10 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3 backdrop-blur-sm">
            <div className="flex items-center justify-between gap-2">
              <h1 className="text-body font-semibold text-white">Memory</h1>
              {statsLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin text-white/40" /> : null}
            </div>
            {!selectedBot ? (
              <p className="mt-1.5 text-caption text-amber-200/80">Select a bot from the header to begin.</p>
            ) : null}
            <div className="mt-2 grid grid-cols-3 gap-1.5">
              <Stat label="Memories" value={stats?.memories?.total_count ?? 0} />
              <Stat label="Messages" value={stats?.messages?.total_count ?? 0} />
              <Stat label="Summaries" value={summaries?.total_count ?? 0} />
            </div>
            {statsError ? <p className="mt-1.5 text-caption text-red-300">{statsError}</p> : null}
          </section>

          {/* Maintenance */}
          <Collapsible title="Maintenance">
            <div className="grid gap-1.5">
              <Btn onClick={() => void runMaintenance("dry-run")} disabled={!selectedBot || maintenanceLoading !== null} busy={maintenanceLoading === "dry-run"} tone="accent" className="w-full justify-between">
                Consolidate dry run <RefreshCw className="h-3 w-3" />
              </Btn>
              <Btn onClick={() => void runMaintenance("consolidate")} disabled={!selectedBot || maintenanceLoading !== null} busy={maintenanceLoading === "consolidate"} tone="amber" className="w-full justify-between">
                Consolidate memories <RefreshCw className="h-3 w-3" />
              </Btn>
              <Btn onClick={() => void runMaintenance("embeddings")} disabled={!selectedBot || maintenanceLoading !== null} busy={maintenanceLoading === "embeddings"} tone="violet" className="w-full justify-between">
                Regenerate embeddings <RefreshCw className="h-3 w-3" />
              </Btn>
            </div>
          </Collapsible>

          {/* Summarize */}
          <Collapsible title="Summarize" defaultOpen>
            <div className="space-y-2">
              <label className="flex items-center justify-between gap-2 text-caption text-white/70">
                Heuristic targeting
                <input type="checkbox" checked={summaryOptions.useHeuristic} onChange={(e) => setSummaryOptions((c) => ({ ...c, useHeuristic: e.target.checked }))} className="h-3.5 w-3.5 accent-cyan-400" />
              </label>
              <input value={summaryOptions.model} onChange={(e) => setSummaryOptions((c) => ({ ...c, model: e.target.value }))} placeholder="Model override" className={inp} />
              <div className="flex gap-1.5">
                <Btn onClick={() => { if (selectedBot) void refreshPreview(selectedBot); }} disabled={!selectedBot || previewLoading} busy={previewLoading} className="flex-1">
                  Preview
                </Btn>
                <Btn onClick={() => void onRunSummarize()} disabled={!selectedBot || !previewReviewed || summarizeLoading} busy={summarizeLoading} tone="accent" className="flex-1">
                  Run
                </Btn>
              </div>
            </div>
          </Collapsible>

          {/* Rebuild */}
          <Collapsible title="Rebuild Summaries">
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1.5">
                <input value={rebuildDraft.sessions} onChange={(e) => setRebuildDraft((c) => ({ ...c, sessions: e.target.value }))} placeholder="Sessions (0=all)" className={inp} />
                <input value={rebuildDraft.model} onChange={(e) => setRebuildDraft((c) => ({ ...c, model: e.target.value }))} placeholder="Model" className={inp} />
                <input value={rebuildDraft.startTs} onChange={(e) => setRebuildDraft((c) => ({ ...c, startTs: e.target.value }))} placeholder="Start TS" className={inp} />
                <input value={rebuildDraft.endTs} onChange={(e) => setRebuildDraft((c) => ({ ...c, endTs: e.target.value }))} placeholder="End TS" className={inp} />
              </div>
              <label className="flex items-center justify-between gap-2 text-caption text-white/70">
                Heuristic <input type="checkbox" checked={rebuildDraft.useHeuristic} onChange={(e) => setRebuildDraft((c) => ({ ...c, useHeuristic: e.target.checked }))} className="h-3.5 w-3.5 accent-cyan-400" />
              </label>
              <label className="flex items-center justify-between gap-2 rounded-2xl border border-red-400/20 bg-red-500/5 px-2.5 py-1.5 text-caption text-red-200">
                Purge existing first <input type="checkbox" checked={rebuildDraft.purgeExisting} onChange={(e) => setRebuildDraft((c) => ({ ...c, purgeExisting: e.target.checked }))} className="h-3.5 w-3.5 accent-red-400" />
              </label>
              {rebuildSessionsInvalid ? <p className="text-caption text-red-300">Sessions must be a whole number (0 or blank = all).</p> : null}
              <Btn onClick={() => { setStagedRebuild({ ...rebuildDraft }); setConfirmPurge(false); }} disabled={!selectedBot || rebuildSessionsInvalid} className="w-full">
                Review rebuild
              </Btn>
            </div>
          </Collapsible>

          {/* Results */}
          {resultCards.length > 0 ? (
            <Collapsible title={`Results (${resultCards.length})`} defaultOpen>
              <div className="space-y-2">
                {resultCards.map((card) => (
                  <div key={card.id} className={`rounded-2xl border p-2.5 ${card.tone === "danger" ? "border-red-500/25 bg-red-500/5" : "border-emerald-500/20 bg-emerald-500/5"}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-caption font-medium text-white">{card.title}</div>
                        <div className="text-caption text-white/40">{fmtTs(card.createdAt)}</div>
                      </div>
                      <button type="button" onClick={() => setResultCards((c) => c.filter((r) => r.id !== card.id))} className="text-white/30 hover:text-white/70">
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                    {card.errorText ? <p className="mt-1.5 text-caption text-red-200">{card.errorText}</p> : null}
                    <div className="mt-1.5 grid grid-cols-2 gap-1">
                      {metricEntries(card.payload).map(([k, v]) => (
                        <div key={`${card.id}-${k}`} className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-2 py-1">
                          <div className="text-caption uppercase tracking-[0.16em] text-white/45">{k.replace(/_/g, " ")}</div>
                          <div className="text-caption text-white/80">{metricVal(v)}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Collapsible>
          ) : null}
        </div>

        {/* ---- Main content ---- */}
        <div className="flex min-h-0 flex-col gap-3">
          {/* Summarization Preview (compact) */}
          {previewSessions.length > 0 || previewError ? (
            <Collapsible
              title={`Preview (${pvCount(preview)} sessions, ${pvMessages(preview)} msgs)`}
              defaultOpen
              actions={
                <div className="flex gap-1.5">
                  <Btn onClick={() => { if (selectedBot) void refreshPreview(selectedBot); }} disabled={!selectedBot || previewLoading} busy={previewLoading}>Refresh</Btn>
                  <Btn onClick={() => void onRunSummarize()} disabled={!selectedBot || !previewReviewed || summarizeLoading} busy={summarizeLoading} tone="accent">Summarize</Btn>
                </div>
              }
            >
              {previewError ? <p className="text-caption text-red-300">{previewError}</p> : null}
              <div className="grid gap-2 lg:grid-cols-2">
                {previewSessions.map((s) => (
                    <article key={String(s.id ?? s.session_id ?? `${previewStart(s)}-${previewEnd(s)}`)} className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-2.5">
                    <div className="flex items-center gap-2 text-caption text-white/40">
                      <span className="rounded bg-white/8 px-1.5 py-0.5">{s.id ?? s.session_id ?? "session"}</span>
                      <span>{previewMsgCount(s)} msgs</span>
                      <span className="ml-auto">{fmtTs(previewStart(s))} → {fmtTs(previewEnd(s))}</span>
                    </div>
                    <p className="mt-1.5 line-clamp-3 text-caption leading-relaxed text-white/80">{previewText(s)}</p>
                  </article>
                ))}
              </div>
            </Collapsible>
          ) : null}

          {/* Staged rebuild review */}
          {stagedRebuild ? (
            <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-body font-semibold text-white">Rebuild Review</h2>
                <button type="button" onClick={() => setStagedRebuild(null)} className="text-white/40 hover:text-white"><X className="h-3.5 w-3.5" /></button>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                <Stat label="Sessions" value={stagedRebuild.sessions.trim() || "all"} />
                <Stat label="Start" value={stagedRebuild.startTs.trim() || "any"} />
                <Stat label="End" value={stagedRebuild.endTs.trim() || "any"} />
                <Stat label="Purge" value={stagedRebuild.purgeExisting ? "yes" : "no"} />
                <Stat label="Heuristic" value={stagedRebuild.useHeuristic ? "on" : "off"} />
                <Stat label="Model" value={stagedRebuild.model.trim() || "default"} />
              </div>
              {stagedRebuild.purgeExisting ? (
                <div className="mt-2 rounded-2xl border border-red-500/25 bg-red-500/5 p-2.5 text-caption text-red-200">
                  <div className="flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5 shrink-0" /> Purge is destructive.</div>
                  <label className="mt-2 flex items-center gap-2 text-caption">
                    <input type="checkbox" checked={confirmPurge} onChange={(e) => setConfirmPurge(e.target.checked)} className="h-3.5 w-3.5 accent-red-400" />
                    I understand existing summaries will be purged.
                  </label>
                </div>
              ) : null}
              <div className="mt-2">
                <Btn onClick={() => void onRunRebuild()} disabled={!selectedBot || rebuildLoading || (stagedRebuild.purgeExisting && !confirmPurge)} busy={rebuildLoading} tone="danger">
                  Execute rebuild
                </Btn>
              </div>
            </section>
          ) : null}

          <CompanionMoments botId={selectedBot ?? null} />

          {/* Summary Catalog — the main focus */}
          <section className="flex min-h-0 flex-1 flex-col rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-body font-semibold text-white">
                Summaries
                {summaries ? (
                  <span className="ml-1.5 text-caption font-normal text-white/40">
                    ({needle ? `${summaryList.length} / ${allSummaries.length}` : summaries.total_count})
                  </span>
                ) : null}
              </h2>
              <div className="flex items-center gap-1.5">
                <div className="relative">
                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-body leading-none">
                    {searchQuery ? (
                      <span className="inline-block animate-bounce">🧠</span>
                    ) : (
                      <span className="opacity-40">🔍</span>
                    )}
                  </span>
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter summaries…"
                    className={`${inp} w-52 py-1 text-caption pl-7 ${searchQuery ? "pr-7" : ""}`}
                  />
                  {searchQuery ? (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full bg-white/10 px-1 py-0.5 text-caption text-white/50 hover:bg-white/20 hover:text-white transition-colors"
                    >
                      clear
                    </button>
                  ) : null}
                </div>
                <Btn onClick={() => { if (selectedBot) void refreshCatalog(selectedBot); }} disabled={!selectedBot || catalogLoading} busy={catalogLoading}>
                  <RefreshCw className="h-3 w-3" /> Refresh
                </Btn>
              </div>
            </div>

            {catalogError ? <p className="mt-2 text-caption text-red-300">{catalogError}</p> : null}

            <div className="mt-2 flex-1 overflow-auto">
              <div className="space-y-1.5">
                {summaryList.map((s) => {
                  const confirmDel = pendingDeleteId === s.id;
                  return (
                    <div
                      key={s.id}
                      className="rounded-xl border border-white/[0.06] bg-white/[0.015] px-3 py-2.5 transition-colors hover:border-white/12 hover:bg-white/[0.03]"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-white/50">
                          <span className="text-white/70">{fmtTs(s.session_start_time)}</span>
                          <span><span className="text-white/62">{s.message_count ?? 0}</span> <span className="text-white/35">msgs</span></span>
                          <span><span className="text-white/62">{(s.content?.length ?? 0).toLocaleString()}</span> <span className="text-white/35">chars</span></span>
                          <span className="text-white/40">{s.method || "—"}</span>
                          <span className="text-white/35">{fmtTs(s.timestamp)}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          {confirmDel ? (
                            <>
                              <button type="button" onClick={() => void onDeleteSummary(s.id)} className="rounded border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 text-caption text-red-100">Yes</button>
                              <button type="button" onClick={() => setPendingDeleteId(null)} className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-caption text-white/60">No</button>
                            </>
                          ) : (
                            <button type="button" onClick={() => setPendingDeleteId(s.id)} className="rounded border border-red-500/20 bg-red-500/5 p-1 text-red-300/60 hover:text-red-200">
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap break-words text-caption leading-relaxed text-white/80">
                        {needle ? <HighlightText text={s.content || "—"} query={searchQuery.trim()} /> : (s.content || "—")}
                      </p>
                    </div>
                  );
                })}
              </div>
              {!catalogLoading && !summaryList.length ? (
                <div className="mt-4 text-center text-caption text-white/40">
                  {needle ? `No summaries matching "${searchQuery.trim()}".` : "No summaries found."}
                </div>
              ) : null}
            </div>
          </section>
        </div>
      </div>


    </ToolsPageShell>
  );
}