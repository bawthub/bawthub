"use client";

import { ChevronDown, Loader2, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Suspense, useRef, useState, type ReactNode } from "react";
import {
  toolsApi,
  type SummarizePreviewResponse,
  type SummarizePreviewSession,
  type SummarizeRunResponse,
} from "@/app/tools/api";
import { useToolsContext } from "@/app/tools/useToolsContext";
import { useSetSelectedBot } from "@/app/useSetSelectedBot";
import BotRosterStrip from "@/app/_components/BotRosterStrip";
import ToolsPageShell from "../_components/ToolsPageShell";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { isAgentBot, useBots } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { memoryKeys } from "./_lib/memoryKeys";
import { parseRebuildSessions } from "./_lib/rebuildSessions";
import { formatTimeRange, msgCount } from "./_lib/summaryList";
import { useCompanionMemory } from "./_lib/useCompanionMemory";
import MemoryHero from "./_components/MemoryHero";
import MemoryList, { type MemoryListHandle } from "./_components/MemoryList";
import MemoryStatus from "./_components/MemoryStatus";
import { Btn, inp, panel } from "./_components/memoryUi";
import SummaryList from "./_components/SummaryList";
import { toEpochMs } from "@/lib/dates";
import { Button } from "@/lib/ui/Button";
import { Notice } from "@/lib/ui/Notice";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type ResultTone = "success" | "danger";
type ResultCard = {
  id: string;
  /** Whose memory it ran on; the page may show another bot by now. */
  bot: string;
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
  const at = toEpochMs(value);
  if (at === null) return String(value);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(at));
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
function pvCount(p: SummarizePreviewResponse | undefined) {
  if (!p) return 0;
  if (typeof p.session_count === "number") return p.session_count;
  return Array.isArray(p.sessions) ? p.sessions.length : 0;
}
function pvMessages(p: SummarizePreviewResponse | undefined) {
  if (!p) return 0;
  if (typeof p.total_messages === "number") return p.total_messages;
  if (!Array.isArray(p.sessions)) return 0;
  return p.sessions.reduce((t, s) => t + previewMsgCount(s), 0);
}

function makeResult(bot: string, title: string, payload: Record<string, unknown>, tone: ResultTone, errorText?: string | null): ResultCard {
  return { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, bot, title, tone, createdAt: Date.now(), payload, errorText };
}

const METRIC_ORDER = [
  "sessions_summarized", "messages_summarized", "sessions_targeted",
  "summaries_replaced", "summaries_purged", "messages_restored",
  "updated_count",
  "total_count", "errors",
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
  const queryClient = useQueryClient();
  const isAdmin = useIsAdmin();
  const enabled = !!selectedBot;
  const preview = useQuery({
    queryKey: memoryKeys.preview(selectedBot ?? ""), queryFn: () => toolsApi.getSummarizePreview(selectedBot!), enabled: enabled && isAdmin, staleTime: 0,
  });
  // Summarize only what this bot's preview has shown.
  const previewReviewed = preview.isSuccess && !preview.isFetching;
  const { bots } = useBots({ includeInactive: true });
  const bot = bots.find((b) => b.slug === selectedBot);
  const botName = bot?.name ?? selectedBot ?? "";
  const remembers = bot !== undefined && !isAgentBot(bot);
  const memory = useCompanionMemory(selectedBot, { enabled: remembers });
  const now = useMinuteNow();
  const list = useRef<MemoryListHandle>(null);
  const botIcon = useBotIcon();
  const setSelectedBot = useSetSelectedBot();
  const [resultCards, setResultCards] = useState<ResultCard[]>([]);
  const [summarizeLoading, setSummarizeLoading] = useState(false);
  const [rebuildLoading, setRebuildLoading] = useState(false);
  const [summaryOptions, setSummaryOptions] = useState({ useHeuristic: true, model: "" });
  const [rebuildDraft, setRebuildDraft] = useState<RebuildDraft>({
    sessions: "", startTs: "", endTs: "", purgeExisting: false, useHeuristic: true, model: "",
  });
  const [stagedRebuild, setStagedRebuild] = useState<RebuildDraft | null>(null);
  const rebuildSessionsInvalid = parseRebuildSessions(rebuildDraft.sessions) === null;
  const [confirmPurge, setConfirmPurge] = useState(false);

  // A staged rebuild was reviewed for one bot; another starts clean.
  const [stagedFor, setStagedFor] = useState(selectedBot);
  if (stagedFor !== selectedBot) {
    setStagedFor(selectedBot);
    setStagedRebuild(null);
    setConfirmPurge(false);
  }

  const refresh = (bot: string) => queryClient.invalidateQueries({ queryKey: memoryKeys.bot(bot) });
  const push = (c: ResultCard) => setResultCards((p) => [c, ...p]);

  // --- actions ---

  const onRunSummarize = async () => {
    if (!selectedBot || !previewReviewed) return;
    setSummarizeLoading(true);
    try {
      push(makeResult(selectedBot, "Summarization complete", await toolsApi.runSummarize(selectedBot, { use_heuristic: summaryOptions.useHeuristic, model: summaryOptions.model.trim() || null }), "success"));
      await refresh(selectedBot);
    } catch (e) { push(makeResult(selectedBot, "Summarization failed", {}, "danger", e instanceof Error ? e.message : "Failed")); }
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
      push(makeResult(selectedBot, "Rebuild complete", r, "success"));
      setStagedRebuild(null); setConfirmPurge(false);
      await refresh(selectedBot);
    } catch (e) { push(makeResult(selectedBot, "Rebuild failed", payload, "danger", e instanceof Error ? e.message : "Failed")); }
    finally { setRebuildLoading(false); }
  };

  const previewSessions = Array.isArray(preview.data?.sessions) ? preview.data.sessions : [];

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <ToolsPageShell mainClassName="@container" header={<>
      <BotRosterStrip selected={selectedBot} onSelect={setSelectedBot} />
      <MemoryHero bot={bot} slug={selectedBot} />
    </>}>
      {/* A phone reads status, memories, summaries, tools; a wide page puts status and tools beside the lists. */}
      <div className="flex flex-col gap-3 @[56rem]:grid @[56rem]:grid-cols-[clamp(300px,24cqw,340px)_minmax(0,1fr)] @[56rem]:items-start">
        <div className="contents @[56rem]:flex @[56rem]:min-w-0 @[56rem]:flex-col @[56rem]:gap-3">
          <div className="@container order-1 min-w-0 empty:hidden">
            {bot && !remembers ? (
              <section aria-label="Memory status" className={panel}>
                <h2 className="flex items-center gap-2 text-body font-semibold text-white">
                  <span aria-hidden className="h-[9px] w-[9px] shrink-0 rounded-full bg-slate-500" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{botName} doesn’t keep memories</span>
                </h2>
                <p className="mt-1 text-label text-white/70">
                  Only chat bots do. {botName} works from the task board, and it still carries summaries of your past chats.
                </p>
              </section>
            ) : memory.data ? (
              <MemoryStatus key={selectedBot} botId={selectedBot!} botName={botName} data={memory.data} now={now} show={memory.show}
                onOpen={(id) => list.current?.open(id)} />
            ) : memory.query.error ? (
              <section aria-label="Memory status" className={panel}>
                <Notice tone="error" size="sm">{memory.query.error.message || "Couldn’t load the memories."}</Notice>
                <Btn className="mt-2 min-h-10" onClick={() => void memory.query.refetch()} busy={memory.query.isFetching}>Try again</Btn>
              </section>
            ) : remembers ? (
              <p role="status" className={`${panel} flex items-center gap-2 text-label text-white/60`}>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Loading memories…
              </p>
            ) : null}
          </div>

          {/* Every tool here changes the bot's summaries for everyone, so only an admin gets them. */}
          {isAdmin ? <div className="order-4 flex min-w-0 flex-col gap-3">
            {/* Summarize */}
            <Collapsible title="Summarize">
              <div className="space-y-2">
                <label className="flex items-center justify-between gap-2 text-caption text-white/70">
                  Heuristic targeting
                  <input type="checkbox" checked={summaryOptions.useHeuristic} onChange={(e) => setSummaryOptions((c) => ({ ...c, useHeuristic: e.target.checked }))} className="h-3.5 w-3.5 accent-cyan-400" />
                </label>
                <input value={summaryOptions.model} onChange={(e) => setSummaryOptions((c) => ({ ...c, model: e.target.value }))} placeholder="Model override" className={inp} />
                <div className="flex gap-1.5">
                  <Btn onClick={() => void preview.refetch()} disabled={!selectedBot || preview.isFetching} busy={preview.isFetching} className="flex-1">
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

            {/* Staged rebuild review */}
            {stagedRebuild ? (
              <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-body font-semibold text-white">Rebuild Review</h2>
                  <Button variant="icon" size="sm" className="shrink-0" aria-label="Close rebuild review" onClick={() => setStagedRebuild(null)}><X className="h-3.5 w-3.5" /></Button>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  <Stat label="Sessions" value={stagedRebuild.sessions.trim() || "all"} />
                  <Stat label="Start" value={stagedRebuild.startTs.trim() || "any"} />
                  <Stat label="End" value={stagedRebuild.endTs.trim() || "any"} />
                  <Stat label="Purge" value={stagedRebuild.purgeExisting ? "yes" : "no"} />
                  <Stat label="Heuristic" value={stagedRebuild.useHeuristic ? "on" : "off"} />
                  <Stat label="Model" value={stagedRebuild.model.trim() || "default"} />
                </div>
                {stagedRebuild.purgeExisting ? (
                  <Notice tone="warning" size="sm" className="mt-2">
                    <p>Purge is destructive.</p>
                    <label className="mt-2 flex items-center gap-2 text-caption">
                      <input type="checkbox" checked={confirmPurge} onChange={(e) => setConfirmPurge(e.target.checked)} className="h-3.5 w-3.5 accent-red-400" />
                      I understand existing summaries will be purged.
                    </label>
                  </Notice>
                ) : null}
                <div className="mt-2">
                  <Btn onClick={() => void onRunRebuild()} disabled={!selectedBot || rebuildLoading || (stagedRebuild.purgeExisting && !confirmPurge)} busy={rebuildLoading} tone="danger">
                    Execute rebuild
                  </Btn>
                </div>
              </section>
            ) : null}

            {/* Results */}
            {resultCards.length > 0 ? (
              <Collapsible title={`Results (${resultCards.length})`} defaultOpen>
                <div className="space-y-2">
                  {resultCards.map((card) => (
                    <div key={card.id} className={`rounded-2xl border p-2.5 ${card.tone === "danger" ? "border-red-500/25 bg-red-500/5" : "border-emerald-500/20 bg-emerald-500/5"}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-caption text-white/80">
                            {botIcon(card.bot)}
                            <span className="min-w-0 break-words">{bots.find((b) => b.slug === card.bot)?.name ?? card.bot}</span>
                          </div>
                          <div className="mt-1 text-caption font-medium text-white">{card.title}</div>
                          <div className="text-caption text-white/40">{fmtTs(card.createdAt)}</div>
                        </div>
                        <Button variant="icon" size="sm" className="shrink-0" aria-label={`Remove result: ${card.title}`} onClick={() => setResultCards((c) => c.filter((r) => r.id !== card.id))}>
                          <X className="h-3.5 w-3.5" />
                        </Button>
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
          </div> : null}
        </div>

        <div className="contents @[56rem]:flex @[56rem]:min-w-0 @[56rem]:flex-col @[56rem]:gap-3">
          <div className="@container order-2 min-w-0 empty:hidden">
            {remembers && memory.data ? (
              <MemoryList key={selectedBot} ref={list} botId={selectedBot!} botName={botName} canSave={bot.uses_tools !== false} data={memory.data} now={now} show={memory.show} />
            ) : null}
          </div>
          <div className="@container order-3 flex min-w-0 flex-col gap-3 empty:hidden">
            {selectedBot ? <SummaryList key={selectedBot} botId={selectedBot} botName={botName} /> : null}

            {/* What Summarize would cover (compact) */}
            {isAdmin && (previewSessions.length > 0 || preview.error) ? (
              <Collapsible
                title={`Preview (${pvCount(preview.data)} session${pvCount(preview.data) === 1 ? "" : "s"}, ${msgCount(pvMessages(preview.data))})`}
                actions={
                  <div className="flex gap-1.5">
                    <Btn onClick={() => void preview.refetch()} disabled={!selectedBot || preview.isFetching} busy={preview.isFetching}>Refresh</Btn>
                    <Btn onClick={() => void onRunSummarize()} disabled={!selectedBot || !previewReviewed || summarizeLoading} busy={summarizeLoading} tone="accent">Summarize</Btn>
                  </div>
                }
              >
                {preview.error ? <p className="text-caption text-red-300">{preview.error.message || "Couldn't load the preview."}</p> : null}
                <div className="grid gap-2 @[72rem]:grid-cols-2">
                  {previewSessions.map((s) => (
                      <article key={String(s.id ?? s.session_id ?? `${previewStart(s)}-${previewEnd(s)}`)} className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-2.5">
                      <div className="flex items-center gap-2 text-caption text-white/50">
                        <span className="rounded bg-white/8 px-1.5 py-0.5">{s.id ?? s.session_id ?? "session"}</span>
                        <span>{msgCount(previewMsgCount(s))}</span>
                        <span className="ml-auto">{formatTimeRange(previewStart(s), previewEnd(s))}</span>
                      </div>
                      <p className="mt-1.5 line-clamp-3 text-caption leading-relaxed text-white/80">{previewText(s)}</p>
                    </article>
                  ))}
                </div>
              </Collapsible>
            ) : null}
          </div>
        </div>
      </div>
    </ToolsPageShell>
  );
}
