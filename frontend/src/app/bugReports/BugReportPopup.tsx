"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Bug, Loader2, Pencil } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import LoadError from "@/app/(app)/(dashboard)/tools/_components/LoadError";
import "@/app/(app)/(dashboard)/tasks/_components/taskModalTypography.css";
import { ApiError } from "@/lib/apiClient";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import {
  cleanedText, declineBugReport, fetchReportHost, rawRequest, readReportBody, REPORT_LIMITS, reportBody, reportReady, reportText,
  sendBugReport, sendProblem, systemName, type BugReport, type ReportField, type ReportText,
} from "@/lib/bugReports";
import { Button, Notice, Textarea } from "@/lib/ui";
import { JumpBar, JumpDivider, jumpFocus, jumpSelected, jumpTab } from "@/lib/ui/JumpBar";
import { PopupShell } from "@/lib/ui/PopupShell";
import { useBotBySlug } from "@/lib/useBots";
import { patchBugReport, useBugReport, useBugReportStore } from "./useBugReport";

const FIELDS: readonly [ReportField, string][] = [
  ["asked", "What you asked for"], ["happened", "What happened"], ["expected", "What should happen"], ["error", "Error from BawtHub"],
];
const TABS = [["top", "Top"], ["report", "Report"], ["raw", "Raw"]] as const;
type Tab = (typeof TABS)[number][0];

/** `state` as it matters here: "again" is a report that may already have arrived, so only the same text can go. */
type Stage = "edit" | "again" | "checking" | "sent";
const stageOf = (report: BugReport): Stage =>
  report.state === "sent" ? "sent" : report.state === "unsure" ? "checking" : report.sent_body ? "again" : "edit";
const STAGE_CHIP: Record<Stage, string> = {
  edit: "Not sent", again: "Did it arrive?", checking: "Checking delivery", sent: "Sent",
};

/** Text that is also its own editor: looks like the report, and grows with it. */
function EditableText({ value, name, label, locked, className, onChange }: {
  value: string; name: ReportField; label: string; locked: boolean; className?: string; onChange: (value: string) => void;
}) {
  if (locked) return <p data-popup-prose className={clsx("whitespace-pre-wrap [overflow-wrap:anywhere]", className)}>{value || "None"}</p>;
  return (
    <Textarea aria-label={label} placeholder={label} value={value} maxLength={REPORT_LIMITS[name]} autoGrow minRows={1}
      onChange={(event) => onChange(name === "title" ? event.target.value.replace(/\s*\n\s*/g, " ") : event.target.value)}
      onKeyDown={name === "title" ? (event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } } : undefined}
      className={clsx("-mx-2 !w-[calc(100%+1rem)] !rounded-lg !border-transparent !bg-transparent !px-2 !py-1 hover:!bg-white/[0.04] focus:!border-sky-300/50 focus:!bg-white/[0.04]", className)} />
  );
}

/** TASK-4919: a bug report a bot wrote, shown whole before the person sends it. Built from the task popup. */
export default function BugReportPopup({ receipt, onClose }: { receipt: string; onClose: () => void }) {
  const titleId = useId();
  const report = useBugReport(receipt);
  return (
    <PopupShell onClose={onClose} labelledBy={titleId} overlayClassName="bg-slate-950/75 backdrop-blur-sm" presentation="workspace"
      dataAttribute="bug-report" keyboardViewport>
      <h2 id={titleId} className="sr-only">Bug report</h2>
      {report.data ? <Report report={report.data} onClose={onClose} refresh={() => report.refetch()} /> : (
        <>
          <JumpBar onClose={onClose} closeLabel="Close" />
          <div className="p-3 sm:px-8 sm:py-4">
            {report.error ? (
              <LoadError what="This report" load={report}>
                {report.error instanceof ApiError && report.error.status === 404 ? "It isn't on this install any more, or it was written for someone else." : undefined}
              </LoadError>
            ) : <p className="flex items-center gap-2 text-body text-white/70"><Loader2 className="h-4 w-4 animate-spin" /> Loading report…</p>}
          </div>
        </>
      )}
    </PopupShell>
  );
}

function Report({ report, onClose, refresh }: { report: BugReport; onClose: () => void; refresh: () => Promise<unknown> }) {
  const client = useQueryClient();
  const { receipt } = report;
  const edits = useBugReportStore((state) => state.edits[receipt]);
  const edit = useBugReportStore((state) => state.edit);
  const host = useQuery({ queryKey: ["bug-report-host"], queryFn: ({ signal }) => fetchReportHost(signal), staleTime: Infinity, retry: false });
  const { bot } = useBotBySlug(report.bot_id);
  const colors = useBotColors();
  const [tab, setTab] = useState<Tab>("top");
  const [rawOpen, setRawOpen] = useState(false);
  const [busy, setBusy] = useState<"send" | "decline" | null>(null);
  const [problem, setProblem] = useState<ReactNode>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const stage = stageOf(report);
  const locked = stage !== "edit" || busy === "send";
  const text = stage === "edit" ? edits ?? report : reportText(report);
  const from = report.sent_body ? readReportBody(report.sent_body) : host.data;
  const body = report.sent_body ?? (host.data ? reportBody(receipt, text, host.data) : null);
  const name = bot?.name ?? report.bot_id;

  const change = (field: ReportField, value: string) => {
    setProblem(null);
    edit(receipt, { title: text.title, asked: text.asked, happened: text.happened, expected: text.expected, error: text.error, [field]: value } satisfies ReportText);
  };

  const scrollTo = (to: Tab) => {
    const area = scroller.current;
    const target = area?.querySelector(`[data-section="${to}"]`);
    if (!area || !target) return;
    area.scrollTo({ top: to === "top" ? 0 : area.scrollTop + target.getBoundingClientRect().top - area.getBoundingClientRect().top - 12 });
  };
  const jump = (to: Tab) => {
    setTab(to);
    // Opening it scrolls to it (onToggle), once its text has its height.
    if (to === "raw" && !rawOpen) setRawOpen(true);
    else scrollTo(to);
  };

  const send = async () => {
    if (!body) return;
    setBusy("send");
    setProblem(null);
    try {
      const { state } = await sendBugReport(receipt, body);
      patchBugReport(client, receipt, { state, sent_body: body });
      edit(receipt, null);
      if (state === "sent") onClose();
    } catch (error) {
      const cleaned = cleanedText(error);
      if (cleaned) {
        edit(receipt, cleaned);
        setProblem("Nothing was sent. BawtHub found private details in the text and took them out. Check it, then send again.");
      } else {
        setProblem(sendProblem(error));
        // Where the report is now, which this try or another window may have changed.
        await refresh();
      }
    } finally {
      setBusy(null);
    }
  };
  const decline = async () => {
    setBusy("decline");
    setProblem(null);
    try {
      patchBugReport(client, receipt, await declineBugReport(receipt));
      onClose();
    } catch (error) {
      setProblem(sendProblem(error));
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <JumpBar onClose={onClose} closeLabel="Close">
        <nav aria-label="Report sections" className="relative flex min-w-0 flex-1 overflow-hidden text-caption font-medium text-sky-100">
          {TABS.map(([key, label], index) => (
            <button key={key} type="button" onClick={() => jump(key)} aria-current={tab === key ? "location" : undefined}
              className={clsx(jumpTab, jumpFocus, tab === key && jumpSelected)}>
              {index > 0 && <JumpDivider />}{label}
            </button>
          ))}
        </nav>
      </JumpBar>
      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] px-3 py-4 sm:px-8">
        <div data-section="top" className="task-detail-modal space-y-4 sm:space-y-5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-3 text-caption text-white/50">
            <span className="inline-flex items-center gap-1 font-mono text-sky-300"><Bug className="h-3.5 w-3.5" aria-hidden /> Bug report</span>
            <span className={clsx("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium",
              stage === "sent" ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-200" : "border-amber-400/25 bg-amber-500/10 text-amber-200")}>{STAGE_CHIP[stage]}</span>
            <BotChip name={name} avatar={bot?.avatar} avatarRender={bot?.avatar_render} palette={getPalette(colors, bot?.display_color ?? bot?.color)} size="sm" />
          </div>
          {stage === "checking" && <Notice tone="info" action={<Button className="min-h-11" onClick={refresh}>Check again</Button>}>
            The report was sent to <strong>{report.headers.Host}</strong>, but no answer came back. BawtHub is finding out whether it arrived.
          </Notice>}
          {stage === "sent" && <Notice tone="success" live={false}>{receipt}. {name} can check when it’s fixed.</Notice>}
          <div className="flex items-start gap-2 text-title font-semibold leading-snug text-white/95">
            <EditableText name="title" label="Title" value={text.title} locked={locked} onChange={(value) => change("title", value)}
              className="min-w-0 flex-1 text-title !font-semibold !leading-snug !text-white/95" />
            {!locked && <Pencil className="mt-2 h-4 w-4 shrink-0 text-white/55" aria-hidden />}
          </div>
          {stage === "edit" && <p className="text-label leading-relaxed text-white/80">
            Only <strong>Send to BawtHub</strong> shares this privately with the team at <strong>{report.headers.Host}</strong>. Check for personal details the automatic cleanup missed.
          </p>}
          <section data-section="report">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-caption font-semibold uppercase tracking-[0.14em] text-white/55">Report</span>
              {!locked && <span className="text-caption text-sky-200">Tap text to edit</span>}
            </div>
            <div className="space-y-3 rounded-2xl border border-white/8 bg-white/[0.04] px-3.5 py-3 text-label leading-relaxed text-white/90">
              {FIELDS.map(([field, label]) => (
                <div key={field}>
                  <strong className="block text-caption text-white/65">{label}</strong>
                  <EditableText name={field} label={label} value={text[field]} locked={locked} onChange={(value) => change(field, value)}
                    className="!leading-relaxed !text-white/90" />
                </div>
              ))}
            </div>
          </section>
          <details data-section="raw" open={rawOpen} onToggle={(event) => {
            const { open } = event.currentTarget;
            setRawOpen(open);
            setTab(open ? "raw" : "top");
            if (open) scrollTo("raw");
          }}>
            <summary className="touch-hit cursor-pointer text-label font-semibold text-sky-200">{stage === "edit" ? "Everything that will be sent" : stage === "again" ? "The original request" : "Everything that was sent"}</summary>
            {body ? <pre data-testid="raw-request" className="mt-2 select-text whitespace-pre-wrap rounded-2xl border border-white/8 bg-white/[0.02] px-3.5 py-3 font-mono text-caption text-white/90 [overflow-wrap:anywhere]">{rawRequest(report, body)}</pre>
              : <LoadError what="The version" load={host} className="mt-2" />}
            <p className="mt-2 text-label text-white/75">The receipt lets {name} check for a fix. The install key lets the team limit or block reports from this install.</p>
          </details>
          {from && <p className="text-label text-white/70">
            Also included: BawtHub {from.version} on {systemName(from.platform)}, {from.install === "docker" ? "Docker" : from.install}, a random install ID and a receipt. The service sees your IP address.
          </p>}
          {!body && !rawOpen && <LoadError what="The version" load={host} />}
        </div>
      </div>
      {(problem || stage === "again") && <div className="shrink-0 space-y-2 px-3 pt-3">
        {problem && <Notice tone="error">{problem}</Notice>}
        {stage === "again" && <Notice tone="warning">
          The first attempt to <strong>{report.headers.Host}</strong> may still arrive, so only this same text can go again. Sending it twice makes one report.
        </Notice>}
      </div>}
      <div className={clsx("flex shrink-0 justify-end gap-2 p-3", !problem && stage !== "again" && "border-t border-white/8")}>
        {stage === "edit" || stage === "again" ? (
          <>
            {report.state !== "declined" && <Button className="min-h-11" disabled={!!busy} loading={busy === "decline"} onClick={decline}>{stage === "again" ? "Don’t retry" : "Don’t send"}</Button>}
            <Button className="min-h-11" variant="primary" disabled={!!busy || !body || !reportReady(text)} loading={busy === "send"} onClick={send}>
              {stage === "again" ? "Send again" : "Send to BawtHub"}
            </Button>
          </>
        ) : <Button className="min-h-11" onClick={onClose}>Close</Button>}
      </div>
    </>
  );
}
