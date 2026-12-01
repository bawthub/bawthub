import { lazy, Suspense, useEffect, useState } from "react";
import { LocalTimeError, localOffsetChoices, resolveTiming, type TimingDraft } from "./timing";
import { scheduleRequest, type ScheduleTiming, type TimingPreview } from "./api";
import CronBoundary from "./CronBoundary";
const CronEditor = lazy(() => import("./CronEditor"));

export interface PreviewState { key: string; timing?: ScheduleTiming; result?: TimingPreview; error?: Error; loading: boolean }
export const previewKey = (user: string, draft: TimingDraft) => JSON.stringify([user, draft]);
export function useTimingPreview(user: string, draft: TimingDraft) {
  const key = previewKey(user, draft);
  const [state, setState] = useState<PreviewState>({ key: "", loading: true });
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const timing = await resolveTiming(JSON.parse(key)[1] as TimingDraft, user, controller.signal);
        const result = await scheduleRequest<TimingPreview>(user, "/preview", { method: "POST", signal: controller.signal, body: JSON.stringify({ timing, count: 5 }) });
        if (!controller.signal.aborted) setState({ key, timing, result, loading: false });
      } catch (error) {
        if (!controller.signal.aborted) setState({ key, loading: false, error: error instanceof Error ? error : new Error(String(error)) });
      }
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, user]);
  return state.key === key ? state : { key, loading: true };
}
export default function TimingFields({ value, onChange, preview }: { value: TimingDraft; onChange: (value: TimingDraft) => void; preview: PreviewState }) {
  const [visual, setVisual] = useState(false);
  const update = <K extends keyof TimingDraft>(key: K, next: TimingDraft[K]) => onChange({ ...value, [key]: next, ...(["local", "starts", "ends", "timezone"].includes(key) ? { offsets: key === "timezone" ? {} : { ...value.offsets, [key]: "" } } : {}) });
  const timeField = (field: "local" | "starts" | "ends", label: string, required = false) => {
    const error = preview.error instanceof LocalTimeError && preview.error.field === field ? preview.error : undefined;
    const choices = localOffsetChoices(error);
    const offsets = Array.from(new Set([...choices, ...(value.offsets[field] ? [Number(value.offsets[field])] : [])]));
    return <div className="space-y-2">
      <label className="schedule-label">{label}<input type="datetime-local" required={required} value={value[field]} onChange={(e) => update(field, e.target.value)} aria-invalid={!!error} /></label>
      {error && <div className="schedule-error" role="alert">{error.message}</div>}
      {offsets.length > 0 && <label className="schedule-label text-body text-white/70">UTC offset for repeated local time
        <select value={value.offsets[field] ?? ""} onChange={(e) => onChange({ ...value, offsets: { ...value.offsets, [field]: e.target.value } })}>
          <option value="">Choose an offset if the local time repeats</option>
          {offsets.map((offset) => <option key={offset} value={offset}>UTC{offset < 0 ? "−" : "+"}{String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:{String(Math.abs(offset) % 60).padStart(2, "0")}</option>)}
        </select>
        <span>The server validates this choice against the selected timezone.</span>
      </label>}
    </div>;
  };
  return <section className="schedule-panel space-y-5" aria-labelledby="schedule-when">
    <h2 id="schedule-when" className="text-title font-semibold">When</h2>
    <label className="schedule-label">Schedule type
      <select value={value.kind} onChange={(e) => update("kind", e.target.value as TimingDraft["kind"])}>
        <option value="once">One time</option><option value="interval">Every interval</option><option value="cron">Calendar & cron</option>
      </select>
    </label>
    <label className="schedule-label">Timezone (IANA)
      <input value={value.timezone} required list="schedule-timezones" onChange={(e) => update("timezone", e.target.value)} placeholder="America/New_York" />
      <datalist id="schedule-timezones">{Array.from(new Set(["UTC", value.timezone, ...Intl.supportedValuesOf("timeZone")])).map((zone) => <option key={zone} value={zone} />)}</datalist>
    </label>
    <p className="text-body text-white/60">Calendar schedules skip nonexistent daylight-saving times and run once at the first occurrence of a repeated minute. One-time and bound dates require an explicit offset when ambiguous.</p>
    {value.kind !== "cron" && timeField("local", value.kind === "once" ? "Run at *" : "First run (interval anchor) *", true)}
    {value.kind === "interval" && <>
      <div className="grid grid-cols-2 gap-3">
        <label className="schedule-label">Every *<input required type="number" min="1" step="1" value={value.interval} onChange={(e) => update("interval", e.target.value)} /></label>
        <label className="schedule-label">Unit<select value={value.unit} onChange={(e) => update("unit", e.target.value as TimingDraft["unit"])}><option value="minutes">Minutes</option><option value="hours">Hours</option><option value="days">Days</option></select></label>
      </div>
      <p className="text-body text-white/60">Elapsed time from the first run, not completion time. Every 24 hours differs from daily at 09:00 across daylight saving.</p>
    </>}
    {value.kind === "cron" && <>
      <div className="space-y-2"><button type="button" className="schedule-button" aria-expanded={visual} onClick={() => setVisual(!visual)}>{visual ? "Close visual preset editor" : "Build from a daily / weekly / monthly preset"}</button><p className="text-body text-white/60">Applying a preset replaces the advanced expression. Advanced expressions stay literal and are never normalized by the visual editor.</p></div>
      {visual && <CronBoundary><Suspense fallback={<p role="status">Loading calendar editor…</p>}><CronEditor value="0 9 * * *" onChange={(cron) => { update("cron", cron); setVisual(false); }} /></Suspense></CronBoundary>}
      <label className="schedule-label">Advanced Unix expression *<input required value={value.cron} onChange={(e) => { setVisual(false); update("cron", e.target.value); }} className="font-mono" spellCheck={false} /></label>
      <p className="text-body text-white/60">Five fields: minute hour day-of-month month day-of-week. Sunday is 0 or 7. Day-of-month and day-of-week use OR, not AND. No seconds, Quartz syntax, or aliases.</p>
      {timeField("starts", "Not before (optional)")}
    </>}
    {value.kind !== "once" && timeField("ends", "End before (optional, exclusive)")}
    <div className="rounded-lg border border-cyan-300/15 bg-cyan-400/5 p-3 space-y-2" aria-live="polite" aria-busy={preview.loading}>
      <h3 className="font-medium">Next {value.kind === "once" ? "run" : "five runs"} · server preview</h3>
      {preview.loading ? <p className="text-white/60">Validating timing…</p> : preview.error ? <div role="alert" className="schedule-error">{preview.error.message}</div> : <>
        {preview.result?.occurrences.length ? <ol className="space-y-2">{preview.result.occurrences.map((o) => <li key={o.utc} className="text-body break-words"><div>{o.local}</div><div className="text-white/60 font-mono text-caption">{o.utc} UTC</div></li>)}</ol> : <p>No future occurrences within these bounds. Adjust the timing before saving.</p>}
        <p className="text-caption text-white/60">{preview.result?.timezone} · Execution times are saved in UTC.</p>
      </>}
    </div>
  </section>;
}
