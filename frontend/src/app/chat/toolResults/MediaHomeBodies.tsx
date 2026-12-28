"use client";

/**
 * Readable bodies for media library, home audio and profile tools
 * (TASK-2622). Remote artwork is never fetched; titles carry the data.
 */

import React from "react";
import Link from "@/lib/AppLink";
import type { ToolResultBodyProps } from "./bodyProps";
import { BAD, GOOD, LABEL, PILL, ParsedResultBody, TEXT, WAIT, When } from "./ResultBodyParts";
import { humanize, num, plural } from "./parse";
import {
  parseAnnouncement, parseMediaAdd, parseMediaHistory, parseMediaLookup, parseMediaPipeline, parseMediaQueue, parseMediaStats,
  parseLookAt, parseProfileReply, profileWrite, parseSpeakers, serviceLabel, speakerName, stageLabel,
  type HistoryRow, type LookAtRow, type QueueRow, type TitleRow,
} from "./mediaHomeResults";
import { ResultFold } from "../toolFullView";

const MUTED = "text-caption text-white/50";

function Errors({ errors }: { errors: { service: string; error: string }[] }) {
  if (errors.length === 0) return null;
  return (
    <ul className="min-w-0 space-y-0.5">
      {errors.map((item) => (
        <li key={item.service} className="flex min-w-0 items-start gap-1.5 text-tool">
          <span className={`${PILL} ${BAD}`}>{serviceLabel(item.service)}</span>
          <span className="min-w-0 break-words text-white/70">{item.error}</span>
        </li>
      ))}
    </ul>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0 space-y-1">
      <h4 className={LABEL}>{title}</h4>
      {children}
    </section>
  );
}

function TitleLine({ row, expanded }: { row: TitleRow; expanded: boolean }) {
  const meta = [
    row.kind ? humanize(row.kind) : null, row.seasons ? plural(row.seasons, "season") : null,
    row.runtime ? `${row.runtime} min` : null, row.maker, row.status ? humanize(row.status) : null,
  ].filter(Boolean);
  return (
    <li className="min-w-0 space-y-0.5">
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
        <span className="font-medium text-tool text-white/90">{row.title}</span>
        {row.year != null && <span className="tabular-nums text-caption text-white/50">{row.year}</span>}
        {row.inLibrary != null && <span className={`${PILL} ${row.inLibrary ? GOOD : WAIT}`}>{row.inLibrary ? "In library" : "Not in library"}</span>}
        {row.inLibrary && row.monitored === false && <span className="text-caption text-white/45">not monitored</span>}
      </p>
      {meta.length > 0 && <p className={MUTED}>{meta.join(" · ")}</p>}
      {row.overview && <p className={`${TEXT} text-white/70 ${expanded ? "" : "line-clamp-2"}`}>{row.overview}</p>}
    </li>
  );
}

function QueueLine({ row }: { row: QueueRow }) {
  const state = row.state ? humanize(row.state.replace(/([a-z])([A-Z])/g, "$1 $2")) : row.status ? humanize(row.status) : undefined;
  const meta = [
    row.progress != null ? `${Math.round(row.progress)}%` : null,
    row.sizeMb ? (row.sizeMb >= 1000 ? `${(row.sizeMb / 1000).toFixed(1)} GB` : `${Math.round(row.sizeMb)} MB`) : null,
    row.timeLeft && row.timeLeft !== "00:00:00" ? `${row.timeLeft} left` : null,
  ].filter(Boolean);
  return (
    <li className="flex min-w-0 items-start gap-1.5 text-tool">
      {state && <span className={`${PILL} ${row.warning ? BAD : WAIT}`}>{state}</span>}
      <span className="min-w-0">
        <span className="block break-words text-white/85">{row.show ?? row.title}</span>
        {row.show && <span className="block break-all text-caption text-white/40">{row.title}</span>}
        {meta.length > 0 && <span className="block tabular-nums text-caption text-white/50">{meta.join(" · ")}</span>}
      </span>
    </li>
  );
}

function HistoryLine({ row }: { row: HistoryRow }) {
  const failed = /fail/i.test(row.event ?? "");
  return (
    <li className="flex min-w-0 items-start gap-1.5 text-tool">
      {row.event && <span className={`${PILL} ${failed ? BAD : /import/i.test(row.event) ? GOOD : WAIT}`}>{humanize(row.event.replace(/([a-z])([A-Z])/g, "$1 $2"))}</span>}
      <span className="min-w-0">
        <span className="block break-all text-white/80">{row.title}</span>
        <span className="flex flex-wrap gap-x-1.5 text-caption text-white/45">
          {row.source && <span>{serviceLabel(row.source)}</span>}
          {row.quality && <span>{row.quality}</span>}
          <When at={row.date} />
        </span>
      </span>
    </li>
  );
}

export function MediaLookupBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseMediaLookup}>
      {(view) => (
        <>
          {view.results.length === 0 ? <p className={MUTED}>No matches.</p> : (
            <ul className="min-w-0 space-y-1.5">{view.results.map((row, index) => <TitleLine key={index} row={row} expanded={expanded} />)}</ul>
          )}
          <Errors errors={view.errors} />
        </>
      )}
    </ParsedResultBody>
  );
}

export function MediaPipelineBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseMediaPipeline}>
      {(view) => (
        <>
          {view.stage && <p className="text-tool font-medium text-white/90">{stageLabel(view.stage)}</p>}
          {view.library.length > 0 && <ul className="min-w-0 space-y-1.5">{view.library.map((row, index) => <TitleLine key={index} row={row} expanded={expanded} />)}</ul>}
          {view.queue.length > 0 && <Section title="Downloading"><ul className="min-w-0 space-y-1">{view.queue.map((row, index) => <QueueLine key={index} row={row} />)}</ul></Section>}
          {view.history.length > 0 && <Section title="Recent history"><ul className="min-w-0 space-y-1">{view.history.map((row, index) => <HistoryLine key={index} row={row} />)}</ul></Section>}
          <Errors errors={view.errors} />
        </>
      )}
    </ParsedResultBody>
  );
}

export function MediaQueueBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseMediaQueue}>
      {(view) => (
        <>
          {view.services.map((service) => (
            <Section key={service.service} title={`${serviceLabel(service.service)} · ${service.total}`}>
              {service.rows.length === 0 ? <p className={MUTED}>Empty.</p> : (
                <ul className="min-w-0 space-y-1">{service.rows.map((row, index) => <QueueLine key={index} row={row} />)}</ul>
              )}
              {service.total > service.rows.length && <p className={MUTED}>{plural(service.total - service.rows.length, "more item")} not listed.</p>}
            </Section>
          ))}
          <Errors errors={view.errors} />
        </>
      )}
    </ParsedResultBody>
  );
}

export function MediaHistoryBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseMediaHistory}>
      {(view) => (
        <>
          {view.rows.length === 0 ? <p className={MUTED}>No history.</p> : (
            <ul className="min-w-0 space-y-1">{view.rows.map((row, index) => <HistoryLine key={index} row={row} />)}</ul>
          )}
          <Errors errors={view.errors} />
        </>
      )}
    </ParsedResultBody>
  );
}

function StatsRow({ label, stats }: { label: string; stats?: Record<string, unknown> }) {
  if (!stats) return null;
  const cells: [string, unknown][] = [["Total", stats.total], ["Monitored", stats.monitored], ["Downloaded", stats.have_file], ["Queued", stats.queue], ["Missing", stats.missing]];
  return (
    <tr className="odd:bg-white/[0.03]">
      <th scope="row" className="px-1.5 text-left font-medium text-white/80">{label}</th>
      {cells.map(([name, value]) => <td key={name} className="px-1.5 text-right tabular-nums text-white/75">{num(value) ?? "–"}</td>)}
    </tr>
  );
}

export function MediaStatsBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseMediaStats}>
      {(view) => {
        const sab = view.downloader;
        const free = num(sab?.free_gb);
        const slots = num(sab?.active_slots);
        return (
          <>
            <div className="min-w-0 overflow-x-auto">
              <table className="w-full min-w-[320px] border-collapse text-tool">
                <thead>
                  <tr className="text-caption text-white/45">
                    <th className="px-1.5 text-left font-medium" />
                    {["Total", "Monitored", "Downloaded", "Queued", "Missing"].map((name) => <th key={name} className="px-1.5 text-right font-medium">{name}</th>)}
                  </tr>
                </thead>
                <tbody>
                  <StatsRow label="Series" stats={view.series} />
                  <StatsRow label="Movies" stats={view.movies} />
                </tbody>
              </table>
            </div>
            {sab && (
              <p className={MUTED}>
                Downloader {sab.paused === true ? "paused" : "running"}
                {slots != null ? ` · ${plural(slots, "active download")}` : ""}
                {typeof sab.speed === "string" && sab.speed !== "0" ? ` · ${sab.speed}B/s` : ""}
                {free != null ? ` · ${free >= 1000 ? `${(free / 1000).toFixed(1)} TB` : `${Math.round(free)} GB`} free` : ""}
              </p>
            )}
            <Errors errors={view.errors} />
          </>
        );
      }}
    </ParsedResultBody>
  );
}

export function MediaAddBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseMediaAdd}>
      {(view) => (
        <div className="min-w-0 space-y-0.5">
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <span className={`${PILL} ${view.already ? WAIT : GOOD}`}>{view.already ? "Already in library" : "Added"}</span>
            <span className="font-medium text-tool text-white/90">{view.title}</span>
            {view.year != null && <span className="tabular-nums text-caption text-white/50">{view.year}</span>}
          </p>
          {(view.kind || view.profile) && <p className={MUTED}>{[view.kind ? humanize(view.kind) : null, view.profile].filter(Boolean).join(" · ")}</p>}
          {view.message && <p className={`${TEXT} text-white/70`}>{view.message}</p>}
        </div>
      )}
    </ParsedResultBody>
  );
}

export function SpeakersBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseSpeakers}>
      {(rows) => rows.length === 0 ? <p className={MUTED}>No speakers.</p> : (
        <ul className="min-w-0 space-y-0.5">
          {rows.map((row) => (
            <li key={row.id} className="flex min-w-0 items-baseline gap-1.5 text-tool">
              {row.state && <span className={`${PILL} ${row.state === "unavailable" ? BAD : row.state === "off" ? WAIT : GOOD}`}>{row.state}</span>}
              <span className="min-w-0">
                <span className="text-white/85">{row.name}</span>
                <span className="ml-1.5 break-all text-caption text-white/40">{row.id}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </ParsedResultBody>
  );
}

export function AnnouncementBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseAnnouncement}>
      {(view) => (
        <div className="min-w-0 space-y-1" onClick={(event) => event.stopPropagation()}>
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <span className={`${PILL} ${view.status === "failed" ? BAD : view.status === "completed" ? GOOD : WAIT}`}>{humanize(view.status)}</span>
            {view.target && <span className="text-tool text-white/85">{speakerName(view.target)}</span>}
            {view.voice && <span className={MUTED}>{view.voice}</span>}
          </p>
          {view.text && <p className={`${TEXT} text-white/75 ${expanded ? "" : "line-clamp-3"}`}>“{view.text}”</p>}
          {view.error && <p className="text-caption text-rose-200/80">{view.error}</p>}
          {view.audio && <audio controls preload="none" src={view.audio} className="h-9 w-full max-w-md" />}
          {view.status === "queued" && <p className={MUTED}>Queued, not yet played.</p>}
        </div>
      )}
    </ParsedResultBody>
  );
}

export function ProfileBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseProfileReply}>
      {(reply) => {
        const write = profileWrite(reply);
        // The opened card's request already shows the value; say only what was saved.
        if (write) return <p className={TEXT}>Saved {write.category} <span className="font-mono text-white/70">{write.key}</span>{!expanded && <span className="text-white/60"> = {write.value}</span>}</p>;
        return <p className={`${TEXT} whitespace-pre-wrap`}>{reply}</p>;
      }}
    </ParsedResultBody>
  );
}


/** App paths open in place; anything else is shown as text, not linked. */
function LookAtLine({ row, muted }: { row: LookAtRow; muted?: boolean }) {
  const linkable = row.link && /^(\/(?!\/)|https?:\/\/)/.test(row.link);
  const Anchor = row.link?.startsWith("/") ? Link : "a";
  return (
    <li className="min-w-0 text-tool">
      {linkable
        ? <Anchor href={row.link} className={`break-words underline decoration-white/25 underline-offset-2 hover:decoration-white/60 ${muted ? "text-white/55" : "text-sky-200"}`}
            onClick={(event) => event.stopPropagation()}>{row.text}</Anchor>
        : <span className={`break-words ${muted ? "text-white/55" : "text-white/85"}`}>{row.text}</span>}
      <span className="ml-1.5 text-caption text-white/40">
        {row.setBy && <span>{row.setBy}</span>}
        {row.setBy && row.at && " · "}
        {row.at && <When at={row.at} />}
      </span>
      {row.link && !linkable && <span className="ml-1.5 break-all text-caption text-white/40">{row.link}</span>}
    </li>
  );
}

// TASK-3551: the homepage "Look at" list as lines with links; dismissed ones collapsed.
export function LookAtBody({ call, expanded, fallback }: ToolResultBodyProps) {
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseLookAt}>
      {(view) => (
        <div className="min-w-0 space-y-1.5">
          {view.items.length === 0 ? <p className={MUTED}>Nothing to look at right now.</p> : (
            <ul className="min-w-0 list-disc space-y-0.5 pl-4 marker:text-white/30">
              {view.items.map((row) => <LookAtLine key={row.id} row={row} />)}
            </ul>
          )}
          {view.dismissed.length > 0 && (
            <ResultFold className="min-w-0">
              <summary className={`cursor-pointer ${LABEL}`}>Dismissed ({view.dismissed.length})</summary>
              <ul className="mt-0.5 min-w-0 list-disc space-y-0.5 pl-4 marker:text-white/20">
                {view.dismissed.map((row) => <LookAtLine key={row.id} row={row} muted />)}
              </ul>
            </ResultFold>
          )}
        </div>
      )}
    </ParsedResultBody>
  );
}
