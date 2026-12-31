"use client";

import { useState } from "react";
import { AlertTriangle, Clock, CloudOff, ExternalLink, Loader2 } from "lucide-react";
import Link from "@/lib/AppLink";
import { earlierLine, failedLine, missingLine, moreLine, newsAbout, NO_SOURCES_LINE, pickedNone, reportName, whenLabel, type ReportItem, type ReportWatch, type TopicReport } from "@/lib/topicReports";
import ReportControls from "./ReportControls";
import { tryReportNow } from "./reportStore";
import { CARD, SECONDARY, TEXT_LINK } from "./styles";

const AMBER = "flex items-start gap-2 border-white/10 px-4 py-3 text-body text-amber-100/85 sm:px-5";
const LIST = "divide-y divide-white/[0.06]";

function Told({ items }: { items: ReportItem[] }) {
  return (
    <ol className={LIST}>
      {items.map((item) => (
        <li key={item.url} className="px-4 py-3 sm:px-5">
          <p className="text-reading leading-7 text-white/90">{item.text}</p>
          <a href={item.url} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1 text-label ${TEXT_LINK}`}>
            {item.source}<ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </li>
      ))}
    </ol>
  );
}

function Headlines({ items }: { items: ReportItem[] }) {
  return (
    <ol className={LIST}>
      {items.map((item) => (
        <li key={item.url} className="px-4 py-3 sm:px-5">
          <a href={item.url} target="_blank" rel="noopener noreferrer" className="group block min-h-11 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70">
            <span className="block text-reading leading-6 text-white/75 underline-offset-4 group-hover:underline">{item.text}</span>
            <span className={`mt-1 flex items-center gap-1 text-label ${TEXT_LINK}`}>
              {item.source}<ExternalLink className="h-3 w-3" aria-hidden="true" />
            </span>
          </a>
        </li>
      ))}
    </ol>
  );
}

/** A report's written lines, then the headlines that fill a short one. */
function Written({ items }: { items: ReportItem[] }) {
  const more = moreLine(items);
  return (
    <>
      <Told items={items.filter((item) => !item.headline)} />
      {more && <><p className="border-y border-white/10 px-4 py-3 text-body text-white/65 sm:px-5">{more}</p><Headlines items={items.filter((item) => item.headline)} /></>}
    </>
  );
}

function Running({ children }: { children: string }) {
  return (
    <p role="status" className="flex items-center gap-2 px-4 py-3 text-body text-cyan-100 sm:px-5">
      <Loader2 className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" /><span>{children}</span>
    </p>
  );
}

/** A request the bot hasn't started. What can be done about it is in the chat. */
function Waiting({ slug, stopped }: { slug: string; stopped: boolean }) {
  return (
    <p role="status" className="flex items-center gap-2 px-4 text-body text-white/80 sm:px-5">
      <Clock className="h-4 w-4 shrink-0 text-amber-200" aria-hidden="true" />
      <span>
        <Link href={`/chat/${encodeURIComponent(slug)}`} className={`inline-flex min-h-11 items-center font-medium ${TEXT_LINK}`}>Open chat</Link>
        {stopped ? " to send it now or cancel." : " to see the request."}
      </span>
    </p>
  );
}

/** The app's own notice for a report that didn't come. */
function Unanswered({ watch, report, bot }: { watch: ReportWatch; report: TopicReport; bot: string }) {
  const [trying, setTrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = watch.state === "on";
  // It may be a retry or the next normal report, and only llm-bawt knows which.
  const next = on && watch.next_at ? `Next run ${whenLabel(watch.next_at, watch.timezone)}.` : "";
  const failed = report.status === "failed";
  const why = failed ? ""
    : report.source_count > 1 && report.missing.length === report.source_count ? `None of the ${report.source_count} sources answered, so this computer may be offline.`
      : "The news search isn’t working right now.";
  const note = error ?? [why, next].filter(Boolean).join(" ");
  const attempt = async () => {
    setTrying(true);
    setError(null);
    try {
      await tryReportNow(watch.bot_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t try again just now.");
    } finally {
      setTrying(false);
    }
  };
  return (
    <div className="flex flex-wrap items-start gap-3.5 px-4 py-4 sm:flex-nowrap sm:items-center sm:px-5">
      <CloudOff className="mt-0.5 h-5 w-5 shrink-0 text-amber-200" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-[calc(100%-40px)] sm:basis-auto" role="status">
        <h2 className="text-reading font-semibold text-white/90">{failed ? failedLine(bot) : NO_SOURCES_LINE}</h2>
        {note && <p className="mt-1 text-body leading-6 text-white/65">{note}</p>}
      </div>
      {on && <button type="button" className={`${SECONDARY} max-sm:w-full`} disabled={trying} onClick={() => void attempt()}>{trying ? "Trying…" : "Try now"}</button>}
    </div>
  );
}

function Body({ watch, bot }: { watch: ReportWatch; bot: string }) {
  const { report, previous } = watch;
  const one = report?.items.length === 1;
  switch (report?.status) {
    case "written": {
      const missing = missingLine(report);
      return <><Written items={report.items} />{missing && <p className={`${AMBER} border-t`}><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{missing}</p>}</>;
    }
    case "headlines":
      return (
        <>
          <p className={`${AMBER} border-b`}><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{`${bot} couldn’t write this report. ${one ? "This is the one headline" : "These are the headlines"} it collected.`}</p>
          <Headlines items={report.items} />
        </>
      );
    case "nothing_new": {
      if (pickedNone(report)) {
        return (
          <>
            <p className="border-b border-white/10 px-4 py-3 text-body text-white/65 sm:px-5">{one ? `${bot} found one headline and didn’t pick it for a written report.`
              : `${bot} didn’t pick any of these for a written report. They’re the headlines it found.`}</p>
            <Headlines items={report.items} />
          </>
        );
      }
      const earlier = earlierLine(report);
      return (
        <>
          <p className={`px-4 py-4 text-reading text-white/80 sm:px-5 ${earlier ? "border-b border-white/10" : ""}`}>{previous ? `Nothing new since ${reportName(previous.slot, watch.timezone)}.`
            : `${bot} found no ${newsAbout(report.noun)} from the last ${watch.cadence === "weekly" ? "week" : "24 hours"}.`}{earlier && ` ${earlier}`}</p>
          {earlier && <Headlines items={report.items} />}
          {!!previous?.items.length && (
            <details className="border-t border-white/10">
              <summary className="min-h-11 cursor-pointer px-4 py-3 text-body text-white/70 sm:px-5 first-letter:uppercase">{reportName(previous.slot, watch.timezone)}</summary>
              <div className="border-t border-white/[0.06]"><Written items={previous.items} /></div>
            </details>
          )}
        </>
      );
    }
    case "no_sources":
    case "failed":
      return <Unanswered watch={watch} report={report} bot={bot} />;
    default:
      if (!report && watch.state !== "on") return <p className="px-4 py-4 text-reading text-white/80 sm:px-5">No report yet.</p>;
      if (report?.waiting) return <Waiting slug={watch.bot_id} stopped={report.waiting.gate === "user_stop"} />;
      return <Running>{report?.status === "writing" ? `${bot} is writing your report.` : `Collecting today’s ${newsAbout(report?.noun ?? watch.noun)}.`}</Running>;
  }
}

/** The report itself, in whatever state it is, with its controls. */
export default function ReportCard({ watch, bot }: { watch: ReportWatch; bot: string }) {
  return (
    <section aria-label={`${watch.report?.label ?? watch.label} report`} className={CARD}>
      <Body watch={watch} bot={bot} />
      <div className="border-t border-white/10 px-4 py-3 sm:px-5"><ReportControls watch={watch} /></div>
    </section>
  );
}
