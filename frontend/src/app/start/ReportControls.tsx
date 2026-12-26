"use client";

import { useRef, useState } from "react";
import { Pause, Pencil, Play, Square } from "lucide-react";
import {
  clockLabel, REPORT_TOPICS, reportLine, reportTimes, zoneLabel, type ReportChange, type ReportWatch,
} from "@/lib/topicReports";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import { changeReport } from "./reportStore";
import { PRIMARY, SECONDARY, SELECT } from "./styles";

/** Pause, change or stop a bot's daily report. The page and the chat show the same one. */
export default function ReportControls({ watch }: { watch: ReportWatch }) {
  const [draft, setDraft] = useState<{ topic: string; time: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const stopped = watch.state === "stopped";
  const paused = watch.state === "paused";
  const line = reportLine(watch);

  const send = async (change: ReportChange, refocus: boolean) => {
    setSaving(true);
    setError(null);
    try {
      await changeReport(watch.bot_id, change);
      setDraft(null);
      if (refocus) changeButton.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t save that. Try again.");
    } finally {
      setSaving(false);
    }
  };
  const close = () => { setDraft(null); setError(null); changeButton.current?.focus(); };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-body text-white/65" role="status">
          {!line.lead.startsWith("Daily") && <span className="sr-only">{watch.cadence === "weekly" ? "Weekly" : "Daily"} report: </span>}
          {line.lead}
          {line.topic && <><b className="font-medium text-white/90">{line.topic}</b>, </>}
          <b className="font-medium text-white/90">{line.strong}</b>{line.tail}
        </p>
        <div className="flex w-full gap-2 sm:w-auto [&>button]:flex-1 max-sm:[&>button]:px-2 sm:[&>button]:flex-none">
          {!stopped && (
            <button type="button" className={SECONDARY} disabled={saving} onClick={() => void send({ state: paused ? "on" : "paused" }, false)}>
              {paused ? <Play className="h-4 w-4" aria-hidden="true" /> : <Pause className="h-4 w-4" aria-hidden="true" />}
              {paused ? "Resume" : "Pause"}
            </button>
          )}
          <button
            ref={changeButton} type="button" className={SECONDARY} aria-expanded={!!draft}
            onClick={() => (draft ? close() : setDraft({ topic: watch.topic, time: watch.local_time }))}
          >
            <Pencil className="h-4 w-4" aria-hidden="true" />{stopped ? "Start again" : "Change"}
          </button>
          {!stopped && (
            <button type="button" className={SECONDARY} disabled={saving} onClick={() => void send({ state: "stopped" }, true)}>
              <Square className="h-4 w-4" aria-hidden="true" />Stop
            </button>
          )}
        </div>
      </div>
      {draft && (
        <div className="mt-3 space-y-3 border-t border-white/10 pt-3">
          <div className="flex gap-3">
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-caption text-white/60">Topic
              <select className={SELECT} value={draft.topic} onChange={(event) => setDraft({ ...draft, topic: event.target.value })}>
                {REPORT_TOPICS.map((topic) => <option key={topic.id} value={topic.id}>{topic.label}</option>)}
              </select>
            </label>
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-caption text-white/60">
              {watch.cadence === "weekly" ? "Every week at" : "Every day at"}
              <select className={SELECT} value={draft.time} onChange={(event) => setDraft({ ...draft, time: event.target.value })}>
                {reportTimes(watch.local_time).map((time) => <option key={time} value={time}>{clockLabel(time)}</option>)}
              </select>
            </label>
          </div>
          <p className="text-caption text-white/55">
            {zoneLabel(watch.timezone)}{watch.timezone === viewerTimeZone() ? ", from this computer" : ""}. A new topic starts with the next report.
          </p>
          <div className="flex gap-2">
            <button
              type="button" className={PRIMARY} disabled={saving}
              onClick={() => void send({ topic: draft.topic, local_time: draft.time, ...(stopped ? { state: "on" as const } : {}) }, true)}
            >{saving ? "Saving…" : "Save"}</button>
            <button type="button" className={SECONDARY} onClick={close}>Cancel</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-body text-amber-100/85">{error}</p>}
    </div>
  );
}
