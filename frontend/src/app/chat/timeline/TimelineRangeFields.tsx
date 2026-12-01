import { useId, useState, type FormEvent } from "react";
import { isTimelineRange, rangeClocks, resolveRange, type TimelineRange } from "./timelineRange";

/** Draft fields never fetch or persist. Apply commits one range. The parent
 * keys this editor by committed range, so calendar/preset picks reset drafts. */
export default function TimelineRangeFields({
  range, today, tz, disabled, onChange,
}: {
  range: TimelineRange; today: string; tz: string; disabled: boolean; onChange: (range: TimelineRange) => void;
}) {
  const id = useId();
  const bounds = resolveRange(range, today);
  const clocks = rangeClocks(range);
  const [from, setFrom] = useState(bounds.since ?? today);
  const [to, setTo] = useState(bounds.until ?? today);
  const [fromTime, setFromTime] = useState(clocks.fromTime ?? "");
  const [toTime, setToTime] = useState(clocks.toTime ?? "");
  const [error, setError] = useState("");
  const apply = (event: FormEvent) => {
    event.preventDefault();
    const next: TimelineRange = {
      kind: "custom", from, to,
      ...(fromTime ? { fromTime } : {}), ...(toTime ? { toTime } : {}),
    };
    if (!isTimelineRange(next) || to < from || to > today) {
      setError("Choose an ordered range of up to 90 days, ending no later than today.");
      return;
    }
    if (from === to && toTime && toTime <= (fromTime || "00:00")) {
      setError("End time must be after start time on the same day.");
      return;
    }
    setError("");
    onChange(next);
  };
  const field = "mt-1 h-11 w-full min-w-0 rounded-md border border-white/15 bg-white/[0.05] px-1.5 text-base text-white/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/70 disabled:opacity-50";
  return (
    <form aria-label="Precise timeline range" onSubmit={apply} className="mt-2 border-t border-white/10 pt-2">
      <fieldset disabled={disabled} className="grid min-w-0 grid-cols-2 gap-2">
        <label htmlFor={`${id}-from`} className="min-w-0 text-white/70">Start date
          <input id={`${id}-from`} type="date" required max={today} value={from} className={field} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label htmlFor={`${id}-to`} className="min-w-0 text-white/70">End date
          <input id={`${id}-to`} type="date" required min={from} max={today} value={to} className={field} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label htmlFor={`${id}-from-time`} className="min-w-0 text-white/70">Start time (optional)
          <input id={`${id}-from-time`} type="time" value={fromTime} className={field} onChange={(e) => setFromTime(e.target.value)} />
        </label>
        <label htmlFor={`${id}-to-time`} className="min-w-0 text-white/70">End time (exclusive)
          <input id={`${id}-to-time`} type="time" value={toTime} className={field} onChange={(e) => setToTime(e.target.value)} />
        </label>
        <button type="submit" className="col-span-2 min-h-11 rounded-md bg-white/10 px-2 text-white/90 hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-50">Apply date/time range</button>
      </fieldset>
      <p className="mt-1 text-white/50">Times in {tz}. Blank clocks include whole days. Repeated DST hours use the earlier start and later end; skipped times are rejected.</p>
      {error && <p role="alert" className="mt-1 text-amber-200">{error}</p>}
    </form>
  );
}
