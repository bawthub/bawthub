"use client";

/**
 * TASK-4360: the last seven days of topic reports from every bot, newest first,
 * each as the bot wrote it, with a link to its chat turn and what it cost.
 *
 * Read on page load and app:resync; `topic_report_saved` frames carry a finished
 * or opened report's row, which goes straight into the list.
 */
import { useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, ChevronLeft, ExternalLink, MessageSquareText, ScrollText, Settings2 } from "lucide-react";
import { useContainerMinWidth } from "@/app/chat/useContainerMinWidth";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import Link from "@/lib/AppLink";
import { onAppEvent } from "@/lib/appEvents";
import { onAppResync } from "@/lib/appResync";
import { getPalette } from "@/lib/botColorUtils";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { dayAndTimeHere } from "@/lib/comingUp";
import { formatSeconds, formatTokens } from "@/lib/format";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import {
  costLabel, fetchSavedReports, noReplyLine, outcomeBadge, parseReportSaved, reportsKey, weekTotal, withReport, type SavedReport,
} from "@/lib/savedReports";
import { markReportOpened } from "@/lib/topicReports";
import { Badge, Notice } from "@/lib/ui";
import { useAppStore } from "@/lib/useAppStore";
import { useBots } from "@/lib/useBots";
import EmptyState from "../_components/EmptyState";
import LoadError from "../_components/LoadError";
import LoadingState from "../_components/LoadingState";
import ToolsPageShell from "../_components/ToolsPageShell";

const PATH = "/ops/reports";
const ACTION = "inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] border border-white/[0.13] bg-white/[0.03] px-3 text-caption font-medium text-slate-200 transition hover:bg-white/[0.07] focus-visible:outline-2 focus-visible:outline-cyan-300";

function useSavedReports(user: string) {
  const qc = useQueryClient();
  const key = useMemo(() => reportsKey(user), [user]);
  const query = useQuery({ queryKey: key, enabled: !!user, retry: false, queryFn: ({ signal }) => fetchSavedReports(user, signal) });
  useEffect(() => onAppEvent("app:topic-report-saved", (detail) => {
    const saved = parseReportSaved(detail);
    if (!saved || saved.user_id !== user.toLowerCase()) return;
    qc.setQueryData<SavedReport[]>(key, (current) => current && withReport(current, saved.report));
  }), [qc, key, user]);
  useEffect(() => onAppResync(() => { void qc.invalidateQueries({ queryKey: key }); }, undefined, { spread: true }), [qc, key]);
  return query;
}

function Bot({ report }: { report: SavedReport }) {
  const { bots } = useBots({ includeInactive: true });
  const colors = useBotColors();
  const bot = bots.find((row) => row.slug === report.bot_id);
  return <BotChip name={bot?.name ?? report.bot_name} avatar={bot?.avatar} avatarRender={bot?.avatar_render}
    palette={getPalette(colors, bot?.color ?? null)} size="sm" variant="plain" uppercase={false} />;
}

function Outcome({ report }: { report: SavedReport }) {
  const badge = outcomeBadge(report.status);
  return badge && <Badge tone={badge.tone}>{badge.label}</Badge>;
}

function ReportRow({ report, active, onOpen }: { report: SavedReport; active: boolean; onOpen: () => void }) {
  return (
    <button type="button" aria-current={active} onClick={onOpen}
      className={`w-full rounded-2xl border px-3 py-2.5 text-left transition focus-visible:outline-2 focus-visible:outline-cyan-300 ${
        active ? "border-cyan-300/25 bg-cyan-400/[0.08]" : "border-white/[0.08] bg-white/[0.025] hover:border-cyan-300/20"}`}>
      <span className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-body font-medium text-white/90 [overflow-wrap:anywhere]">
          {report.label} report
          {!report.opened && <span className="ml-2 text-caption font-semibold text-cyan-200">New</span>}
        </span>
        <span className="shrink-0 text-caption tabular-nums text-white/75">{costLabel(report.usage)}</span>
      </span>
      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-white/62">
        <time dateTime={report.at}>{dayAndTimeHere(report.at)}</time>
        <Bot report={report} />
        <Outcome report={report} />
      </span>
    </button>
  );
}

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-white/55">{name}</dt>
      <dd className="text-body tabular-nums text-white/90 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function Facts({ report }: { report: SavedReport }) {
  const { usage, sources } = report;
  const failed = sources.filter((source) => source.error);
  const unlisted = report.missing.filter((label) => !failed.some((source) => source.label === label));
  const paid = Object.entries(usage?.paid_searches ?? {});
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-b border-white/[0.08] px-3 py-3 @[39rem]:grid-cols-4 @[39rem]:px-4">
      <Fact name="Turn cost">{costLabel(usage)}</Fact>
      <Fact name="Model">{usage?.model ?? "Not recorded"}</Fact>
      <Fact name="Tokens">{usage ? <>
        {formatTokens(usage.tokens_in)} in, {formatTokens(usage.tokens_out)} out
        {usage.cached_in > 0 && <span className="block text-caption text-white/55">{formatTokens(usage.cached_in)} of the input was cached</span>}
      </> : "Not recorded"}</Fact>
      <Fact name="Time taken">{usage?.seconds ? formatSeconds(usage.seconds) : "Not recorded"}</Fact>
      {sources.length > failed.length && <div className="col-span-full"><Fact name="Sources used">
        {sources.filter((source) => !source.error).map((source) => `${source.label} (${source.found})`).join(", ")}
      </Fact></div>}
      {failed.length + unlisted.length > 0 && <div className="col-span-full"><Fact name="Sources that failed">
        <span className="text-amber-100">{[...failed.map((source) => `${source.label}: ${source.error}`), ...unlisted].join("; ")}</span>
      </Fact></div>}
      {paid.length > 0 && <div className="col-span-full"><Fact name="Paid searches, not in the cost">
        {paid.map(([label, count]) => `${label} ×${count}`).join(", ")}
      </Fact></div>}
    </dl>
  );
}

function Body({ report }: { report: SavedReport }) {
  if (report.reply) return <RichMarkdown content={report.reply} className="markdown-body chat-markdown max-w-[80ch]" />;
  return (
    <div className="space-y-3 text-reading text-white/85">
      <p className="flex items-start gap-2">
        {(report.status === "failed" || report.status === "no_sources") && <AlertTriangle className="mt-1 h-4 w-4 shrink-0 text-amber-200" aria-hidden="true" />}
        {noReplyLine(report)}
      </p>
      {report.error && <p className="whitespace-pre-wrap text-body text-white/65">{report.error}</p>}
      {report.stories.length > 0 && <ul className="space-y-2">
        {report.stories.map((story) => <li key={story.url}>
          <a href={story.url} target="_blank" rel="noopener noreferrer" className="underline-offset-4 hover:underline">{story.text}</a>
          <span className="ml-2 inline-flex items-center gap-1 text-caption text-white/55">{story.source}<ExternalLink className="h-3 w-3" aria-hidden="true" /></span>
        </li>)}
      </ul>}
    </div>
  );
}

function ReportReader({ report, onBack }: { report: SavedReport; /** Set when the list is hidden behind the report. */ onBack?: () => void }) {
  const chat = `/chat/${encodeURIComponent(report.bot_id)}`;
  const root = useRef<HTMLElement>(null);
  const alone = !!onBack;
  // The row that had focus is hidden while reading, so focus moves here.
  useEffect(() => {
    if (!alone) return;
    root.current?.focus({ preventScroll: true });
    root.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [alone, report.id]);
  return (
    <article ref={root} tabIndex={-1} aria-label={`${report.label} report, ${dayAndTimeHere(report.at)}`}
      className="@container min-w-0 scroll-mt-40 rounded-[14px] border border-white/[0.09] bg-slate-950/50 outline-none [overflow-wrap:anywhere]">
      <header className="flex flex-col gap-2 border-b border-white/[0.08] px-3 py-2.5 @[39rem]:flex-row @[39rem]:items-center @[39rem]:gap-3 @[39rem]:px-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-title font-semibold text-white/95">{report.label} report</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-slate-300/90">
            <time dateTime={report.at}>{dayAndTimeHere(report.at)}</time><Bot report={report} /><Outcome report={report} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onBack && <button type="button" onClick={onBack} className={`${ACTION} mr-auto`}><ChevronLeft className="h-4 w-4" aria-hidden="true" />Reports</button>}
          {report.turn_id && <Link href={`/ops/turn-logs?turn_id=${encodeURIComponent(report.turn_id)}&bot=${encodeURIComponent(report.bot_id)}`} className={ACTION}>
            <ScrollText className="h-4 w-4" aria-hidden="true" />Turn log
          </Link>}
          <Link href={report.message_id ? `${chat}?message=${encodeURIComponent(report.message_id)}` : chat} className={ACTION}>
            <MessageSquareText className="h-4 w-4" aria-hidden="true" />Open in chat
          </Link>
        </div>
      </header>
      <Facts report={report} />
      <div className="px-3 py-3 @[39rem]:px-4 @[39rem]:py-4"><Body report={report} /></div>
    </article>
  );
}

function Week({ reports }: { reports: SavedReport[] }) {
  const total = weekTotal(reports);
  return (
    <div className="mb-3 px-1 text-body text-white/75">
      <p className="tabular-nums">Last 7 days: <b className="font-semibold text-white/95">{total.cost}</b> · {total.tokens} tokens</p>
      {total.note && <p className="text-caption text-white/55">{total.note}</p>}
    </div>
  );
}

function UserReports({ user }: { user: string }) {
  const [params, setParams] = useSearchParams();
  const [paneRef, wide] = useContainerMinWidth<HTMLDivElement>(890);
  const load = useSavedReports(user);
  const reports = load.data;
  const id = params.get("id");
  const asked = reports?.find((report) => report.id === id);
  const shown = asked ?? (wide ? reports?.[0] : undefined);
  const gone = !!id && !!reports && !asked;

  useToolsPageControls(PATH, {
    count: reports?.length ? `${reports.length} ${reports.length === 1 ? "report" : "reports"}` : undefined,
    actions: [{ label: "Report settings", Icon: Settings2, href: "/start" }],
  });

  const unread = shown && !shown.opened ? shown : null;
  const unreadId = unread?.id, unreadBot = unread?.bot_id;
  useEffect(() => {
    if (unreadId && unreadBot) void markReportOpened(unreadBot, user, unreadId).catch(() => {});
  }, [unreadId, unreadBot, user]);

  const list = !reports?.length ? null : (
    <div className="min-w-0">
      <Week reports={reports} />
      <div className="space-y-2">
        {reports.map((report) => <ReportRow key={report.id} report={report} active={report.id === shown?.id}
          onOpen={() => setParams({ id: report.id }, { replace: wide, preventScrollReset: true })} />)}
      </div>
    </div>
  );
  return (
    <div ref={paneRef} className="space-y-3">
      <LoadError what="Reports" load={load} />
      {load.isPending && <LoadingState label="Loading reports" />}
      {gone && <Notice tone="info" title="That report isn’t here any more.">Reports are kept for 7 days.</Notice>}
      {reports?.length === 0 && <>
        <EmptyState title="No reports in the last 7 days" description="Each report a bot makes for you is kept here for a week, with what it cost." />
        <p className="text-center"><Link href="/start" className={ACTION}>Set up a daily report</Link></p>
      </>}
      {wide ? list && <div className="grid grid-cols-[clamp(20rem,33%,32rem)_minmax(0,1fr)] items-start gap-3.5">
        {list}{shown && <ReportReader key={shown.id} report={shown} />}
      </div>
        : shown ? <ReportReader report={shown} onBack={() => setParams({}, { replace: true })} /> : list}
    </div>
  );
}

export default function ToolsReportsPage() {
  const user = useAppStore((state) => state.selectedUser);
  return (
    <ToolsPageShell className="gap-3" header={<h1 className="sr-only">Reports</h1>}>
      {user ? <UserReports key={user} user={user} /> : null}
    </ToolsPageShell>
  );
}
