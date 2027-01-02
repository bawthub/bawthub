"use client";

import { useRef, useState } from "react";
import { Pause, Pencil, Play, Square } from "lucide-react";
import {
  clockLabel, pickedTopic, REPORT_TOPICS, reportLine, reportTimes, topicChoice, zoneLabel, type ReportChange, type ReportWatch,
} from "@/lib/topicReports";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import ReportSources from "./ReportSources";
import { changeReport } from "./reportStore";
import { PRIMARY, SECONDARY, SELECT } from "./styles";
import TopicField from "./TopicField";
import { useTopicCheck } from "./useTopicCheck";

/** Pause, change or stop a bot's daily report. The page and the chat show the same one.
 *  `pickOnly` keeps the topic a list: the ready-made ones, and the report's own typed one. */
export default function ReportControls({ watch, pickOnly = false }: { watch: ReportWatch; pickOnly?: boolean }) {
  const [draft, setDraft] = useState<{ topic: string; time: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const stopped = watch.state === "stopped";
  const paused = watch.state === "paused";
  const line = reportLine(watch, undefined, !pickOnly);
  const choice = draft && topicChoice(draft.topic);
  const check = useTopicCheck(pickOnly ? "" : draft?.topic ?? "");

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
  /** What the open form changes, so turning reports back on keeps it too. */
  const edits: ReportChange = draft ? { ...(choice && choice !== topicChoice(watch.label) ? { topic: choice } : {}), local_time: draft.time } : {};
  const unusable = !!draft && (!choice || !!check.refused);

  const time = draft && (
    <label className={`flex flex-col gap-1 text-caption text-white/60 ${pickOnly ? "min-w-0 flex-1" : ""}`}>
      {watch.cadence === "weekly" ? "Every week at" : "Every day at"}
      <select className={SELECT} value={draft.time} onChange={(event) => setDraft({ ...draft, time: event.target.value })}>
        {reportTimes(watch.local_time).map((at) => <option key={at} value={at}>{clockLabel(at)}</option>)}
      </select>
    </label>
  );

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-body text-white/65" role="status">
          {!/^(Daily|Weekly)/.test(line.lead) && <span className="sr-only">{watch.cadence === "weekly" ? "Weekly" : "Daily"} report: </span>}
          {line.lead}
          {line.topic && <><b className="font-medium text-white/90">{line.topic}</b>, </>}
          <b className="font-medium text-white/90">{line.strong}</b>{line.tail}
        </p>
        <div className="flex w-full gap-2 sm:w-auto [&>button]:flex-1 max-sm:[&>button]:px-2 sm:[&>button]:flex-none">
          {paused || stopped ? (
            <button type="button" className={SECONDARY} disabled={saving || unusable} onClick={() => void send({ ...edits, state: "on" }, false)}>
              <Play className="h-4 w-4" aria-hidden="true" />{stopped ? "Start again" : "Resume"}
            </button>
          ) : (
            <button type="button" className={SECONDARY} disabled={saving} onClick={() => void send({ state: "paused" }, false)}>
              <Pause className="h-4 w-4" aria-hidden="true" />Pause
            </button>
          )}
          <button
            ref={changeButton} type="button" className={SECONDARY} aria-expanded={!!draft}
            onClick={() => (draft ? close() : setDraft({ topic: watch.label, time: watch.local_time }))}
          >
            <Pencil className="h-4 w-4" aria-hidden="true" />Change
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
          {pickOnly ? (
            <div className="flex gap-3">
              <label className="flex min-w-0 flex-1 flex-col gap-1 text-caption text-white/60">Topic
                <select className={SELECT} value={draft.topic} onChange={(event) => setDraft({ ...draft, topic: event.target.value })}>
                  {!pickedTopic(watch.label) && <option value={watch.label}>{watch.label}</option>}
                  {REPORT_TOPICS.map((topic) => <option key={topic.id} value={topic.label}>{topic.label}</option>)}
                </select>
              </label>
              {time}
            </div>
          ) : (
            <>
              <TopicField value={draft.topic} onChange={(topic) => setDraft({ ...draft, topic })} check={check} disabled={saving} beside={time} />
              <ReportSources />
            </>
          )}
          <p className="text-caption text-white/55">
            {zoneLabel(watch.timezone)}{watch.timezone === viewerTimeZone() ? ", from this computer" : ""}. A new topic starts with the next report.
          </p>
          <div className="flex gap-2">
            <button
              type="button" className={PRIMARY} disabled={saving || unusable}
              onClick={() => void send(edits, true)}
            >{saving ? "Saving…" : "Save"}</button>
            <button type="button" className={SECONDARY} onClick={close}>Cancel</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-body text-amber-100/85">{error}</p>}
    </div>
  );
}
