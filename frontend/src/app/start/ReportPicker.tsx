"use client";

import { useState } from "react";
import { clockLabel, DEFAULT_REPORT_TIME, reportTimes, topicChoice, zoneLabel } from "@/lib/topicReports";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import ReportSources from "./ReportSources";
import { changeReport } from "./reportStore";
import { CARD, PRIMARY, SELECT } from "./styles";
import TopicField from "./TopicField";
import { useTopicCheck } from "./useTopicCheck";

/** Starts a daily report for someone who chose none in setup. */
export default function ReportPicker({ bot }: { bot: string }) {
  const [text, setText] = useState("");
  const [time, setTime] = useState(DEFAULT_REPORT_TIME);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const topic = topicChoice(text);
  const check = useTopicCheck(text);
  const start = async () => {
    if (!topic) return;
    setSaving(true);
    setError(null);
    try {
      await changeReport(bot, { topic, local_time: time, timezone: viewerTimeZone(), state: "on", run_now: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t save that. Try again.");
      setSaving(false);
    }
  };
  return (
    <section aria-labelledby="start-daily-report" className={`${CARD} px-4 py-4 sm:px-5`}>
      <h2 id="start-daily-report" className="text-reading font-semibold text-white/90">Daily report</h2>
      <p className="mt-1 text-body leading-6 text-white/60">Off. Your first report starts as soon as you turn it on.</p>
      <div className="mt-3"><TopicField value={text} onChange={setText} check={check} disabled={saving} /></div>
      <div className="mt-3"><ReportSources /></div>
      {topic && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-body text-white/70">
          <span>Every day at</span>
          <select aria-label="Report time" className={SELECT} value={time} disabled={saving} onChange={(event) => setTime(event.target.value)}>
            {reportTimes().map((option) => <option key={option} value={option}>{clockLabel(option)}</option>)}
          </select>
          <span className="text-white/55">{zoneLabel(viewerTimeZone())}</span>
          <button type="button" className={PRIMARY} disabled={saving || !!check.refused} onClick={() => void start()}>{saving ? "Starting…" : "Start reports"}</button>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-body text-amber-100/85">{error}</p>}
    </section>
  );
}
