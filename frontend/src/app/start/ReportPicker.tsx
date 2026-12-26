"use client";

import { useState } from "react";
import { clockLabel, DEFAULT_REPORT_TIME, REPORT_TOPICS, reportTimes, zoneLabel } from "@/lib/topicReports";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import { changeReport } from "./reportStore";
import { CARD, PRIMARY, SECONDARY, SELECT } from "./styles";

/** Starts a daily report for someone who chose none in setup. */
export default function ReportPicker({ bot }: { bot: string }) {
  const [topic, setTopic] = useState<string | null>(null);
  const [time, setTime] = useState(DEFAULT_REPORT_TIME);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = REPORT_TOPICS.find((row) => row.id === topic);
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
      <p role="status" className="mt-1 text-body leading-6 text-white/60">
        {chosen ? `${chosen.label}, every day. The first one starts right away.` : "Off. Pick a topic to get a short report every day, starting with one right away."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {REPORT_TOPICS.map((row) => (
          <button
            key={row.id} type="button" aria-pressed={row.id === topic} disabled={saving}
            className={row.id === topic ? PRIMARY : SECONDARY} onClick={() => setTopic(row.id === topic ? null : row.id)}
          ><span aria-hidden="true">{row.icon}</span>{row.label}</button>
        ))}
      </div>
      {topic && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-body text-white/70">
          <span>Every day at</span>
          <select aria-label="Report time" className={SELECT} value={time} disabled={saving} onChange={(event) => setTime(event.target.value)}>
            {reportTimes().map((option) => <option key={option} value={option}>{clockLabel(option)}</option>)}
          </select>
          <span className="text-white/55">{zoneLabel(viewerTimeZone())}</span>
          <button type="button" className={PRIMARY} disabled={saving} onClick={() => void start()}>{saving ? "Starting…" : "Start reports"}</button>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-body text-amber-100/85">{error}</p>}
    </section>
  );
}
