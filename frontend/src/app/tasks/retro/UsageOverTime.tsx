"use client";

// TASK-4821: tokens over the picked range, by hour for a day and by day for anything longer.
// Beside the cost circles, never in place of them. Built to "Usage page with the added graph over time", revision 1.

import { useId, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { Tokens } from "@/lib/usageSpend";
import { pointTotal, type TimelinePoint, type UsageTimeline } from "@/lib/usageTimeline";
import { TOKEN_KINDS, compact, count, shareOf, zoneName } from "./weeklyRetroRows";
import styles from "./UsageOverTime.module.css";

/** Round steps from 0 to at least `max`, four at most. */
export function axisLevels(max: number): number[] {
  const size = 10 ** Math.floor(Math.log10(Math.max(1, max / 4)));
  const step = [1, 2, 5, 10].map((n) => n * size).find((n) => max <= 4 * n)!;
  return Array.from({ length: Math.max(1, Math.ceil(max / step)) + 1 }, (_, i) => i * step);
}

/** What each point is called: on the axis, and in full. Times are on the reader's own clock. */
export function pointNames({ unit, asOf, points }: UsageTimeline, timeZone?: string) {
  const text = (at: string, format: Intl.DateTimeFormatOptions) => new Date(at).toLocaleString("en-US", { ...format, timeZone });
  const clock = (at: string, zone = false) => text(at, { hour: "numeric", minute: "2-digit", ...(zone ? { timeZoneName: "short" } : {}) })
    .replace(":00", "");
  const day = (at: string) => text(at, { month: "short", day: "numeric" });
  const last = points[points.length - 1];
  // Where the clocks change, an hour can come twice, so its zone is named too.
  const zoned = unit === "hour" && zoneOf(points[0].start, timeZone) !== zoneOf(last.end, timeZone);
  const every = unit === "hour" ? 3 : points.length <= 7 ? 1 : Math.ceil(points.length / 8);
  const partial = (point: TimelinePoint) => point.start < asOf && asOf < point.end;
  return {
    partial, every,
    now: clock(asOf),
    tick: (point: TimelinePoint, i: number) => i % every ? null
      : unit === "hour" ? clock(point.start).replace(" ", "").toLowerCase()
        : points.length <= 7 ? text(point.start, { weekday: "short" }) : day(point.start),
    full: (point: TimelinePoint) => {
      const end = partial(point) ? asOf : point.end;
      if (unit === "hour") return `${day(point.start)}, ${clock(point.start, zoned)}–${clock(end, zoned)}`;
      return `${text(point.start, { weekday: "short" })}, ${day(point.start)}${partial(point) ? ` to ${clock(asOf)}` : ""}`;
    },
  };
}
const zoneOf = (at: string, timeZone?: string) =>
  new Date(at).toLocaleString("en-US", { timeZone, timeZoneName: "longOffset" }).split("GMT")[1];

/** The point under the pointer, `across` the plot from 0 to 1. Null over time still to come: the reading stays put. */
export function slotAt(across: number, points: number, past: number): number | null {
  const slot = Math.max(0, Math.min(Math.floor(across * points), points - 1));
  return slot < past ? slot : null;
}

const amount = (tokens: number | null) => tokens === null ? "Not reported" : count(tokens);

/** A bar's kinds of token, from the bottom up. */
function stackOf(tokens: Tokens, total: number): string {
  let at = 0;
  const parts = TOKEN_KINDS.map(({ key, color }) => `${color} ${at}% ${at += shareOf(tokens[key], total) ?? 0}%`);
  return `linear-gradient(to top,${parts.join(",")})`;
}

/** `title` and `note` say whose tokens these are; `hint` is what else the reader can pick. With `onClear`
 *  they are one bot's, and it goes back to everyone's. */
export function UsageOverTime({ timeline, title: of, note, hint, onClear, className }: {
  timeline: UsageTimeline; title: string; note?: string; hint?: string; onClear?: () => void; className: string;
}) {
  const id = useId();
  const [picked, setPicked] = useState<string | null>(null);
  const [asTable, setAsTable] = useState(false);
  const { unit, asOf, points } = timeline;
  // Time still to come has a place on the axis, but no figure to read.
  const past = points.filter((point) => point.start < asOf);
  const totals = past.map(pointTotal);
  const peak = totals.reduce<number>((best, total, i) => (total ?? 0) > (totals[best] ?? 0) ? i : best, 0);
  const max = totals[peak] ?? 0;
  const title = `${of} by ${unit}`;
  const heading = <h2><span>{title}</span>{note && <small>{note}</small>}</h2>;
  // One bot's graph keeps its size even when it is empty, so the rows under it stay where they are.
  if (!max && !(onClear && past.length)) return <section className={`${className} ${styles.graph}`} aria-label={title}>
    <div className={styles.top}>{heading}</div>
    <p className={styles.none}>No tokens recorded for these dates and filters.</p>
  </section>;

  const names = pointNames(timeline);
  const found = past.findIndex((point) => point.start === picked);
  const selected = found < 0 ? peak : found;
  const show = (i: number) => setPicked(past[Math.max(0, Math.min(i, past.length - 1))].start);
  const levels = axisLevels(max);
  const top = levels[levels.length - 1];
  const when = `${max && selected === peak ? "Peak · " : ""}${names.full(past[selected])}`;
  const tokens = totals[selected];
  const value = tokens === null ? "Not reported" : `${count(tokens)} tokens`;
  const current = past.some(names.partial);

  const read = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const slot = slotAt((event.clientX - box.left) / box.width, points.length, past.length);
    if (slot !== null) show(slot);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const to = { ArrowRight: selected + 1, ArrowUp: selected + 1, ArrowLeft: selected - 1, ArrowDown: selected - 1,
      Home: 0, End: past.length - 1, Escape: peak }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    show(to);
  };

  return <section className={`${className} ${styles.graph}`} aria-label={title}>
    <div className={styles.top}>
      {heading}
      {onClear && <button type="button" className={styles.clear} onClick={onClear}><span aria-hidden>✕ </span>All bots</button>}
      <button type="button" className={styles.toggle} aria-controls={id} aria-expanded={asTable}
        onClick={() => setAsTable(!asTable)}>{asTable ? "Graph" : "Table"}</button>
    </div>
    <div hidden={asTable}>
      <div className={styles.read}><span>{when}</span><strong>{value}</strong></div>
      <dl className={styles.parts}>{TOKEN_KINDS.map(({ key, label, color }) => <div key={key}>
        <dt><i aria-hidden style={{ background: color }} />{label}</dt><dd>{compact(past[selected].tokens?.[key] ?? null)}</dd>
      </div>)}</dl>
      <div className={`${styles.plot} ${unit === "hour" ? styles.hours : ""}`} role="slider" tabIndex={0} aria-label={title}
        aria-valuemin={1} aria-valuemax={past.length} aria-valuenow={selected + 1} aria-valuetext={`${when}, ${value}`}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); read(event); }}
        onPointerMove={(event) => {
          if (event.pointerType === "mouse" || event.currentTarget.hasPointerCapture(event.pointerId)) read(event);
        }}>
        {levels.map((level) => <div key={level} className={styles.rule} style={{ bottom: `${100 * level / top}%` }} aria-hidden>
          <span>{compact(level)}</span></div>)}
        <div className={styles.bins} aria-hidden>
          {points.map((point, i) => {
            const tick = names.tick(point, i);
            const partial = names.partial(point);
            // Every other label goes where there is no room for them all.
            const extra = points.length > 7 && i / names.every % 2 === 1;
            return <div key={point.start} className={styles.bin} data-on={i === selected || undefined} data-partial={partial || undefined}>
              {point.tokens && !!totals[i] && <i style={{ height: `${100 * totals[i] / top}%`, "--parts": stackOf(point.tokens, totals[i]) } as CSSProperties} />}
              {tick !== null && <span className={extra ? styles.extra : undefined}>{tick}</span>}
            </div>;
          })}
        </div>
        {!max && <p className={styles.empty}>No tokens recorded for this bot.</p>}
      </div>
      <div className={styles.tip}><span>Tap or drag for exact counts{hint && `. ${hint}`}</span>
        {current && <span className={styles.running}>{unit === "hour" ? "This hour" : "Today"} to {names.now}</span>}</div>
    </div>
    <div id={id} className={styles.figures} hidden={!asTable}><table>
      <thead><tr><th scope="col">{unit === "hour" ? "Hour" : "Day"} · {zoneName(past[past.length - 1].start.slice(0, 10))}</th>
        <th scope="col">Total</th>{TOKEN_KINDS.map(({ key, label }) => <th key={key} scope="col">{label}</th>)}</tr></thead>
      <tbody>{past.map((point, i) => <tr key={point.start} data-on={i === selected || undefined}>
        <td>{names.full(point)}</td><td>{amount(totals[i])}</td>
        {TOKEN_KINDS.map(({ key }) => { const own = point.tokens?.[key] ?? null; return <td key={key} title={amount(own)}>{compact(own)}</td>; })}
      </tr>)}</tbody>
    </table></div>
  </section>;
}
