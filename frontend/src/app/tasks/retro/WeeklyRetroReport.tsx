"use client";

// TASK-3960: the Usage page ("weekly retro" in code) as three overview panels and
// sortable tables. Every row shows cost, tokens, turns and requests together; exact figures open inside it.
// Layout approved as "Weekly Retro · Cost and usage", revision 6.

import { useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { withTaskModalParam } from "@/app/tasks/taskModalUrl";
import { getPalette } from "@/lib/botColorUtils";
import { RETRO_NOTES, type RetroTotals, type WeeklyRetro } from "@/lib/taskRetro";
import { useBots } from "@/lib/useBots";
import type { Spend } from "@/lib/usageSpend";
import { PRICED_KINDS, PRICE_COLOR, Price, PriceLegend, Prices, SPOKEN } from "./prices";
import { retroMoney } from "./RetroView";
import { SpendBreakdown } from "./SpendBreakdown";
import {
  MISSING, SORT_METRICS, compact, costSlices, count, dateRange, metricOf, nextSort, percentText, plural, roleRows, shareOf,
  sortRows, taskRow, tokenTotal, utcMoment, type RetroRow, type Sort, type SortMetric,
} from "./weeklyRetroRows";
import styles from "./WeeklyRetroReport.module.css";

const TOP_TASKS = 5;
const BY_COST: Sort = { metric: "cost", descending: true };
type People = "bot" | "role";
const PEOPLE: { key: People; label: string }[] = [{ key: "bot", label: "Bots" }, { key: "role", label: "Roles" }];
const TOKEN_KINDS = [
  { key: "cache_read_tokens", label: "Cache reads", color: "#4ad6c3" },
  { key: "fresh_input_tokens", label: "Fresh input", color: "#a895ff" },
  { key: "output_tokens", label: "Output", color: "#ffb978" },
] as const;

const percent = (n: number | null) => n === null ? MISSING : percentText(n);
const CELL: Record<Exclude<SortMetric, "cost">, (n: number | null) => string> = { tokens: compact, turns: count, requests: count };
const spoken = (spend: Spend) => PRICED_KINDS.filter((kind) => spend[kind] !== null)
  .map((kind) => `${SPOKEN[kind]} ${retroMoney(spend[kind])}`).join(", ") || "Cost not reported";

function Switch<K extends string>({ label, items, value, onChange, className = "" }: {
  label: string; items: { key: K; label: string }[]; value: K; onChange: (next: K) => void; className?: string;
}) {
  return <div className={`${styles.switches} ${className}`} role="group" aria-label={label}>
    {items.map((item) => <button key={item.key} type="button" aria-pressed={item.key === value}
      onClick={() => onChange(item.key)}>{item.label}</button>)}
  </div>;
}

const Dot = ({ color }: { color: string }) => <i className={styles.dot} style={{ background: color }} aria-hidden />;

function TokenStripe({ totals }: { totals: RetroTotals }) {
  const whole = tokenTotal(totals);
  return <div className={styles.stripe} aria-hidden>
    {TOKEN_KINDS.map(({ key, color }) => <i key={key}
      style={{ background: color, width: `${shareOf(totals.metrics[key].value, whole) ?? 0}%` }} />)}
  </div>;
}

/** Exact figures. Inside a row, where cost and requests already show, it gives cost share and cache reuse instead. */
function Breakdown({ totals, whole }: { totals: RetroTotals; whole?: Spend }) {
  const m = totals.metrics;
  const shares = PRICED_KINDS.filter((kind) => totals.spend[kind] !== null);
  const facts: { label: string; value: ReactNode; color?: string }[] = [
    { label: "Total tokens", value: count(tokenTotal(totals)) },
    ...TOKEN_KINDS.map(({ key, label, color }) => ({ label, value: count(m[key].value), color })),
    ...(whole === undefined
      ? [{ label: "Cost", value: <Prices spend={totals.spend} /> }, { label: "Requests", value: count(m.model_requests.value) }]
      : [{ label: "Cost share", value: shares.length ? shares.map((kind) => <span key={kind} className="block" style={{ color: PRICE_COLOR[kind] }}>
        <span className="sr-only">{SPOKEN[kind]}: </span>{percent(shareOf(totals.spend[kind], whole[kind]))}</span>) : MISSING }, { label: "Cache reuse", value: percent(totals.cacheReadPct) }]),
    { label: "Cache writes", value: count(m.cache_write_tokens.value) },
    { label: "Unpriced turns", value: count(totals.turns - m.cost_usd.measured) },
  ];
  return <div className={styles.breakdown}>
    <TokenStripe totals={totals} />
    <dl className={styles.pairs}>{facts.map(({ label, value, color }) => <div key={label}>
      <dt>{label}{color && <Dot color={color} />}</dt><dd>{value}</dd>
    </div>)}</dl>
  </div>;
}

function Rows({ heading, rows, sort, onSort, whole, limit = rows.length, name, taskHref }: {
  heading: string; rows: RetroRow[]; sort: Sort; onSort: (next: Sort) => void; whole: Spend; limit?: number;
  name?: (row: RetroRow) => ReactNode; taskHref?: (task: string) => string;
}) {
  if (!rows.length) return <p className={styles.empty}>No task work recorded for these dates and filters.</p>;
  const longest = Math.max(...rows.map((row) => metricOf(row.totals, "cost") ?? 0));
  return <>
    <div className={styles.cols}>
      <span>{heading}</span>
      {SORT_METRICS.map(({ key, label }) => {
        const active = sort.metric === key;
        return <button key={key} type="button" className={active ? styles.sorted : undefined}
          aria-label={`Sort by ${label}${active ? `, ${sort.descending ? "descending" : "ascending"}` : ""}`}
          onClick={() => onSort(nextSort(sort, key))}>{active && (sort.descending ? "↓ " : "↑ ")}{label}</button>;
      })}
    </div>
    {sortRows(rows, sort).slice(0, limit).map((row) => {
      const cost = metricOf(row.totals, "cost");
      const { spend } = row.totals;
      const cells = SORT_METRICS.flatMap(({ key, label }) => key === "cost" ? [] : [{ key, label, text: CELL[key](metricOf(row.totals, key)) }]);
      return <details key={row.key} className={styles.row}>
        <summary aria-label={[row.label, spoken(spend),
          ...cells.map((c) => `${c.label} ${c.text === MISSING ? "not reported" : c.text}`)].join(", ")}>
          <span className={styles.rname}>{name ? name(row) : row.label}</span>
          <span className={`${styles.val} ${styles.cost}`}><Prices spend={spend} /></span>
          {cells.map((c) => <span key={c.key} className={`${styles.val} ${c.text === MISSING ? styles.missing : ""}`}>{c.text}</span>)}
          <span className={styles.track} style={cost === null ? { visibility: "hidden" } : undefined}>
            <i className={styles.bar} style={{ width: `${shareOf(cost, longest) ?? 0}%`,
              background: PRICE_COLOR[spend.api !== null && spend.api === cost ? "api" : "subscription"] }} />
          </span>
        </summary>
        <Breakdown totals={row.totals} whole={whole} />
        {row.task && taskHref && <Link className={styles.taskLink} to={taskHref(row.task)}>Open {row.task}</Link>}
      </details>;
    })}
  </>;
}

function Gauge({ label, value, color, whole }: { label: string; value: number | null; color: string; whole?: boolean }) {
  return <div>
    <span>{label}</span><b>{value === null ? MISSING : percentText(value, whole)}</b>
    <i style={{ "--p": `${value ?? 0}%`, "--fill": color } as CSSProperties} aria-hidden />
  </div>;
}

function Overview({ data, roles }: { data: WeeklyRetro; roles: RetroRow[] }) {
  const { totals } = data;
  const { assigned, candidates } = data.attribution;
  const slices = costSlices(roles);
  const rings = PRICED_KINDS.filter((kind) => slices[kind].length);
  return <div className={styles.overview}>
    <section className={`${styles.slab} ${styles.viz}`}>
      <div className={styles.line}><h2>Cost by role</h2></div>
      <div className={styles.costviz}>
        {rings.length === 0 && <div className={styles.donut} style={{ "--pie": "#324568" } as CSSProperties}><b>{MISSING}</b></div>}
        {rings.map((kind) => <div key={kind} className={styles.donut} style={{ "--pie": `conic-gradient(${
          slices[kind].map(({ color, from, to }) => `${color} ${from}% ${to}%`).join(",")})` } as CSSProperties}>
          <b><Price kind={kind} value={totals.spend[kind]} /></b>
        </div>)}
        {rings.length > 0 && <dl className={styles.key}>{slices[rings[0]].map(({ label, color }, i) => <div key={label}>
          <dt><Dot color={color} />{label}</dt>{rings.map((kind) => <dd key={kind} style={{ color: PRICE_COLOR[kind] }}>
            <span className="sr-only">{SPOKEN[kind]}: </span>{percentText(slices[kind][i].share, slices[kind][i].share === 100)}</dd>)}
        </div>)}</dl>}
      </div>
    </section>
    <section className={`${styles.slab} ${styles.viz} ${styles.tokenviz}`}>
      <div className={styles.line}><h2>Tokens</h2><small>{plural(data.byBot.length, "bot")}</small></div>
      <strong>{compact(tokenTotal(totals))}</strong>
      <div className={styles.mix}>
        <TokenStripe totals={totals} />
        <dl>{TOKEN_KINDS.map(({ key, label, color }) => <div key={key}>
          <dt><Dot color={color} />{label}</dt><dd>{compact(totals.metrics[key].value)}</dd>
        </div>)}</dl>
      </div>
    </section>
    <section className={`${styles.slab} ${styles.viz} ${styles.activity}`}>
      <div className={styles.line}><h2>Activity</h2><small>{plural(data.tasks.length, "task")}</small></div>
      <dl>
        <div><dt>Task turns</dt><dd>{count(totals.turns)}</dd></div>
        <div><dt>Requests</dt><dd>{count(metricOf(totals, "requests"))}</dd></div>
      </dl>
      <div className={styles.gauges}>
        <Gauge label="Cache reuse" value={totals.cacheReadPct} color="#4ad6c3" />
        <Gauge label="Linked turns" value={shareOf(assigned, candidates)} whole={assigned === candidates} color="#a895ff" />
      </div>
    </section>
  </div>;
}

function Unlinked({ data }: { data: WeeklyRetro }) {
  const { missingLinkedTurns } = data.attribution;
  const { turns } = data.unattributed;
  if (!turns && !missingLinkedTurns) return null;
  return <details className={styles.info}>
    <summary>Unlinked turns <small>{count(turns)}</small></summary>
    <div>
      {missingLinkedTurns > 0 && <p>{plural(missingLinkedTurns, "task link")} had no matching usage.</p>}
      {turns > 0 && <Breakdown totals={data.unattributed} />}
    </div>
  </details>;
}

function Quota({ quota }: { quota: WeeklyRetro["quota"] }) {
  const points = quota.estimatedPct;
  const short = points === null ? "Unavailable"
    : `Est. ${points > 0 && points < 0.1 ? "<0.1" : (Math.round(points * 10) / 10).toLocaleString()} points`;
  return <details className={styles.info}>
    <summary>Claude weekly quota <small>{short}</small></summary>
    <div>
      {points === null ? quota.reason
        : <>Estimated share of the first Claude subscription’s weekly limit used by this work, not the remaining
          balance. Based on the share of recorded costs on that subscription{quota.asOf && ` through ${utcMoment(quota.asOf)}`}.</>}
      {quota.start && quota.end && ` Week of ${dateRange(quota.start, quota.end)}`}
      {quota.pricedCoverage !== null && ` · ${percentText(quota.pricedCoverage)} priced`}
      {quota.start && quota.end && "."}
    </div>
  </details>;
}

export function WeeklyRetroFrame({ range, scope, children }: { range: { from: string; to: string }; scope: string; children: ReactNode }) {
  return <main className={styles.retro}>
    <div className={`${styles.line} ${styles.heading}`}>
      <h1>Usage</h1>
      <span className={styles.light}>{dateRange(range.from, range.to)} · UTC{scope && ` · ${scope}`}</span>
    </div>
    {children}
  </main>;
}

/** `query` is the page's URL query, kept on task links so closing a task returns to the same view. */
export function WeeklyRetroReport({ data, query }: { data: WeeklyRetro; query: string }) {
  const [people, setPeople] = useState<People>("role");
  const [peopleSort, setPeopleSort] = useState(BY_COST);
  const [taskSort, setTaskSort] = useState(BY_COST);
  // Narrow panes show one panel at a time; wide ones ignore this.
  const [showTasks, setShowTasks] = useState(false);
  const [allTasks, setAllTasks] = useState(false);
  const { bots } = useBots({ includeInactive: true });
  const colors = useBotColors();

  const notices = data.warnings.filter((w) => !RETRO_NOTES.includes(w));
  const botChip = (slug: string | null) => {
    if (slug === null) return "No bot recorded";
    const bot = bots.find((b) => b.slug === slug);
    return <BotChip name={bot?.name ?? slug} palette={getPalette(colors, bot?.display_color ?? bot?.color)}
      avatar={bot?.avatar} avatarRender={bot?.avatar_render} variant="plain" size="sm" />;
  };
  const roles = roleRows(data.byRole);
  const botRows: RetroRow[] = data.byBot.map(({ key, totals }) =>
    ({ key, bot: key, label: bots.find((b) => b.slug === key)?.name ?? key, totals }));
  const tasks = data.tasks.map(taskRow);

  return <>
    <PriceLegend className="mt-2 mb-3" />
    {notices.map((notice) => <p key={notice} role="status" className={styles.notice}>{notice}</p>)}
    <SpendBreakdown rows={data.spend} bot={botChip} />
    <Overview data={data} roles={roles} />

    <Switch label="Compare" className={styles.phone} value={showTasks ? "task" : people}
      items={[...PEOPLE, { key: "task", label: "Tasks" }]}
      onChange={(next) => { setShowTasks(next === "task"); if (next !== "task") setPeople(next); }} />

    <div className={styles.duo}>
      <section className={`${styles.slab} ${styles.plot} ${showTasks ? styles.inactive : ""}`}>
        <header className={styles.line}>
          <h2>{people === "role" ? "By role" : "By bot"}</h2>
          <Switch label="Compare" className={styles.wide} items={PEOPLE} value={people} onChange={setPeople} />
        </header>
        <Rows key={people} heading={people === "role" ? "Role" : "Bot"} rows={people === "role" ? roles : botRows}
          sort={peopleSort} onSort={setPeopleSort} whole={data.totals.spend} name={people === "role" ? undefined : (row) => botChip(row.key)} />
      </section>
      <section className={`${styles.slab} ${styles.plot} ${showTasks ? "" : styles.inactive}`}>
        <header className={styles.line}><h2>By task</h2><small>{plural(tasks.length, "task")}</small></header>
        <Rows heading="Task" rows={tasks} sort={taskSort} onSort={setTaskSort} whole={data.totals.spend}
          limit={allTasks ? undefined : TOP_TASKS}
          taskHref={(task) => `/tasks/usage${withTaskModalParam(`?${query}`, task)}`} />
        {tasks.length > TOP_TASKS && <button type="button" className={styles.more} aria-expanded={allTasks}
          onClick={() => setAllTasks(!allTasks)}>
          {allTasks ? `Show top ${TOP_TASKS}` : `Show all ${count(tasks.length)} tasks`}
        </button>}
      </section>
    </div>

    <section className={`${styles.slab} ${styles.below}`} aria-label="Details">
      <Unlinked data={data} />
      <details className={styles.info}>
        <summary>Usage details <small>Token breakdown</small></summary>
        <div><Breakdown totals={data.totals} /></div>
      </details>
      <Quota quota={data.quota} />
      <details className={styles.info}>
        <summary>How the numbers work <small /></summary>
        <div>
          Totals include only reported amounts; a dash means nothing was
          reported. Tokens add fresh input, cache reads and output. Cache writes are already part of fresh input. Roles
          here are inferred from review messages and current tags.
        </div>
      </details>
    </section>
  </>;
}
