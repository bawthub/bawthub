"use client";

// TASK-4556: who spent what: by model, by account (API key or subscription) and by bot.
// Layout approved as "Usage: Overview, Models, Accounts, Bots", version 5.

import { memo, useCallback, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { accountLabel, type ProviderDescriptor } from "@/app/providers/useProviders";
import { displayVendor, namedAccessPathLabel, OLLAMA_CLOUD, providerDisplayName } from "@/app/models/modelProviders";
import { formatModelName } from "@/app/chat/modelLabel";
import { MOBILE_CHROME_ATTR } from "@/lib/mobileChrome";
import { largerOf, spendOf, tokensOf, tokenSum, type PricedKind, type Spend, type SpendRow, type TokenMetric } from "@/lib/usageSpend";
import type { WeeklyRetro } from "@/lib/taskRetro";
import { botTimeline } from "@/lib/usageTimeline";
import { PRICE_COLOR, Price } from "./prices";
import { SortButton } from "./SortButton";
import { UsageOverTime } from "./UsageOverTime";
import { MISSING, TOKEN_KINDS, compact, count, percentText, plural, shareOf, sortByValue, type CostItem, type Sort } from "./weeklyRetroRows";
import styles from "./SpendBreakdown.module.css";

export type SpendView = "models" | "accounts" | "bots";
/** A line of a view's table. One line can hold several, each opening on its own: the bots that no longer
 *  exist, the jobs that work for no bot, the dated versions of a model. */
type Group = { key: string; name: string; rows: SpendRow[]; parts?: Group[] };
type BotLabel = (slug: string | null) => ReactNode;
/** What a table can be sorted by. Accounts are paid one way each, so theirs is one cost. */
type SpendMetric = "tokens" | TokenMetric | PricedKind | "cost";
type Order = (groups: Group[]) => Group[];
/** What a row's expanded lines show first and second, and the names of those columns. */
type Lines = { order: Order; columns: [string, string]; first: (row: SpendRow) => ReactNode; second: (row: SpendRow) => string;
  /** Draws the bot of a job's line. With it, a job done for several bots is one line that opens to each. */
  bot?: BotLabel;
  /** Name a background line's job in its note, where the first column is something else. */
  noteJob?: boolean };

function groupBy(rows: readonly SpendRow[], name: (row: SpendRow) => string): Group[] {
  const groups = new Map<string, SpendRow[]>();
  for (const row of rows) {
    const key = name(row);
    const seen = groups.get(key);
    if (seen) seen.push(row); else groups.set(key, [row]);
  }
  return [...groups].map(([key, own]) => ({ key, name: key, rows: own })).sort(byCost);
}
const rank = (group: Group) => largerOf(spendOf(group.rows)) ?? -1;
const byCost = (a: Group, b: Group) => rank(b) - rank(a);
const VALUE: Record<SpendMetric, (group: Group) => number | null> = {
  tokens: ({ rows }) => tokenSum(tokensOf(rows)),
  ...Object.fromEntries(TOKEN_KINDS.map(({ key }) => [key, ({ rows }: Group) => tokensOf(rows)[key]])) as Record<TokenMetric, (group: Group) => number | null>,
  api: ({ rows }) => spendOf(rows).api,
  subscription: ({ rows }) => spendOf(rows).subscription, cost: ({ rows }) => largerOf(spendOf(rows)) };
/** Until a column is picked, a table keeps its own order: the larger cost first. */
const orderBy = (sort: Sort<SpendMetric> | null): Order => (groups) =>
  sort ? sortByValue(groups, VALUE[sort.metric], sort.descending) : groups;

const DELETED_CHATS = "Deleted chats";
/** Keys of the By bot lines that aren't a bot. */
const DELETED_BOTS = "\0deleted";
const NO_BOT = "\0background";
const isJob = (row: SpendRow) => row.source === "background";
const jobOf = (row: SpendRow) => row.job ? row.job[0].toUpperCase() + row.job.slice(1) : "Job not recorded";
const modelOf = (row: SpendRow) => row.source === "deleted" ? DELETED_CHATS : formatModelName(row.model) ?? "Model not recorded";

/** The release date a provider puts after a model's name: 2026-04-21, 20260421, 1214 or 2507. */
const VERSION = /-(?:20\d\d-\d\d-\d\d|20\d{6}|(?:0[1-9]|1[0-2])[0-3]\d|2\d(?:0[1-9]|1[0-2]))$/;
/** One line per model. Its versions are lines inside it, once there are several. */
const byModel = (rows: readonly SpendRow[]): Group[] =>
  groupBy(rows, (row) => row.source === "deleted" ? DELETED_CHATS : modelOf(row).replace(VERSION, "")).map((model) => {
    const parts = groupBy(model.rows, modelOf);
    return parts.length > 1 ? { ...model, parts } : { ...model, name: parts[0].name };
  });

/** Ollama's cloud models are recorded under the local connection, at no price. */
const onOllamaCloud = (row: SpendRow) => row.kind === "local" && displayVendor({ key: row.path, vendor: "local" }, row.model) === OLLAMA_CLOUD;

function accountOf(row: SpendRow, providers: readonly ProviderDescriptor[]): string {
  if (row.kind === "local") return providerDisplayName(onOllamaCloud(row) ? OLLAMA_CLOUD : "local");
  const vendor = row.vendor ? providerDisplayName(row.vendor) : row.path;
  if (row.kind === "unknown" || !vendor) return "Account unknown";
  if (row.kind === "api") return row.earlierKey ? `${vendor} · Key unknown` : row.keyName ? `${vendor} · ${row.keyName}` : vendor;
  const account = accountLabel(row.path, providers) ?? namedAccessPathLabel(row.path) ?? "Subscription";
  return account.includes("@") ? `Claude · ${account}` : account.startsWith("Claude") ? account : `${vendor} · ${account}`;
}

/** The lines of all three tables, which their cost graphs draw too. */
export function spendGroups(rows: readonly SpendRow[], deletedBots: readonly string[], providers: readonly ProviderDescriptor[]): Record<SpendView, Group[]> {
  const deleted = new Set(deletedBots);
  const isDeleted = (row: SpendRow) => row.bot !== null && deleted.has(row.bot);
  const gone = rows.filter(isDeleted);
  const jobs = rows.filter((row) => isJob(row) && row.bot === null);
  const kinds = [...new Set(rows.map((row) => row.kind))];
  return {
    models: byModel(rows),
    // One provider can be paid both ways: those are two accounts.
    accounts: kinds.flatMap((kind) => groupBy(rows.filter((row) => row.kind === kind), (row) => accountOf(row, providers))
      .map((group) => ({ ...group, key: `${kind} ${group.name}` }))),
    bots: [
      ...(gone.length ? [{ key: DELETED_BOTS, name: "Deleted bots", rows: gone, parts: groupBy(gone, (row) => row.bot!) }] : []),
      ...[...groupBy(rows.filter((row) => !isDeleted(row) && !jobs.includes(row)), (row) => row.bot ?? ""),
        ...(jobs.length ? [{ key: NO_BOT, name: "Background work", rows: jobs, parts: groupBy(jobs, jobOf) }] : [])].sort(byCost),
    ],
  };
}
export const spendItems = (groups: readonly Group[]): CostItem[] =>
  groups.map(({ key, name, rows }) => ({ key, label: name, spend: spendOf(rows) }));

const total = (rows: readonly SpendRow[], of: "turns" | "unpriced" | "uncounted") => rows.reduce((n, row) => n + row[of], 0);

/** Turns and background calls missing a figure: "3 turns unpriced", "1 background call unpriced". */
function lacking(rows: readonly SpendRow[], of: "unpriced" | "uncounted", words: string) {
  const turns = total(rows.filter((r) => !isJob(r)), of);
  const calls = total(rows.filter(isJob), of);
  return [turns && `${plural(turns, "turn")} ${words}`, calls && `${plural(calls, "background call")} ${words}`];
}
/** Work with no dollar amount, in words: "3 turns unpriced · 12 turns local". */
function unpriced(rows: readonly SpendRow[]): string {
  const local = total(rows.filter((r) => r.kind === "local" && !onOllamaCloud(r)), "turns");
  const cloud = total(rows.filter(onOllamaCloud), "turns");
  return [...lacking(rows, "unpriced", "unpriced"),
    local && `${plural(local, "turn")} local`, cloud && `${plural(cloud, "turn")} on ${providerDisplayName(OLLAMA_CLOUD)}`].filter(Boolean).join(" · ");
}

const unitOf = (rows: readonly SpendRow[]) => rows[0].source === "background" ? "call" : "turn";
const SHARE_OF: Record<PricedKind, string> = { api: "API charges", subscription: "subscription estimates" };

/** A token total, then what it is made of: a column each, or each under its own name where there's no room for
 *  column names. Short; exact figures are on hover. */
function TokenCells({ rows }: { rows: readonly SpendRow[] }) {
  const tokens = tokensOf(rows);
  const cells = [{ key: "total", label: "Total", value: tokenSum(tokens) }, ...TOKEN_KINDS.map(({ key, label }) => ({ key, label, value: tokens[key] }))];
  return <>{cells.map(({ key, label, value }) => <span key={key} title={value === null ? `${label}: none reported` : `${label}: ${count(value)} tokens`}
    className={`${styles.tokens} ${key === "total" ? "" : styles.part} ${value === null ? styles.missing : ""}`}><em>{label} </em>{compact(value)}</span>)}</>;
}

/** One use inside an opened row. Its share is of that row's amount of the same kind. */
type LineProps = { rows: SpendRow[]; whole: Spend; lines: Lines; mixed: boolean };
function Line({ rows, whole, lines, mixed, as: Box = "div" }: LineProps & { as?: "div" | "summary" }) {
  const [row] = rows;
  const kind = row.kind === "api" || row.kind === "subscription" ? row.kind : null;
  const cost = kind && spendOf(rows)[kind];
  const share = kind && shareOf(cost, whole[kind]);
  const missing = total(rows, "unpriced");
  const notes = [isJob(row) && (lines.noteJob ? `Background · ${jobOf(row)}` : "Background"), row.source === "deleted" && "Model not recorded"].filter(Boolean);
  return <Box className={styles.item}>
    <span>{lines.first(row)}</span>
    <span>{lines.second(row)}{notes.length > 0 && <small>{notes.join(" · ")}</small>}</span>
    <span className={styles.qty}>{count(total(rows, "turns"))}<span className={mixed ? undefined : styles.unit}> {unitOf(rows)}{total(rows, "turns") !== 1 && "s"}</span>
      {missing > 0 && <small>{count(missing)} unpriced</small>}</span>
    <TokenCells rows={rows} />
    <span className={styles.fraction} title={kind ? `Share of this row’s ${SHARE_OF[kind]}` : undefined}
      style={kind ? { color: PRICE_COLOR[kind] } : undefined}>{share === null ? MISSING : percentText(share)}</span>
    <span className={`${styles.money} ${styles.figure}`}>{kind ? <Price kind={kind} value={cost} />
      : <small>{row.kind === "local" ? "Local" : MISSING}</small>}</span>
  </Box>;
}

/** A job done for several bots: its total, opening to each bot's part. */
function JobLine({ bots, lines, ...line }: LineProps & { bots: Group[] }) {
  return <details>
    <Line {...line} lines={{ ...lines, first: jobOf }} as="summary" />
    {bots.map((own) => <Line key={own.key} {...line} rows={own.rows} lines={{ ...lines, first: (row) => lines.bot!(row.bot) }} />)}
  </details>;
}

/** What an opened model, account or bot lists: one line per use, and per job of background work. */
function Inner({ rows, lines, id, children }: { rows: SpendRow[]; lines: Lines; id: (row: SpendRow) => string; children?: ReactNode }) {
  const units = new Set(rows.map((row) => unitOf([row])));
  const mixed = units.size > 1;
  const whole = spendOf(rows);
  const uncounted = lacking(rows, "uncounted", "without full token counts").filter(Boolean).join(" · ");
  return <div className={styles.inner}>
    {children}
    {uncounted && tokenSum(tokensOf(rows)) !== null && <p>{uncounted}</p>}
    <div className={styles.itemhead}>
      {lines.columns.map((name) => <span key={name}>{name}</span>)}
      <span>{mixed ? "Volume" : units.has("call") ? "Calls" : "Turns"}</span>
      <span>Total</span>{TOKEN_KINDS.map(({ key, label }) => <span key={key}>{label}</span>)}<span>Share</span><span>Cost</span>
    </div>
    {lines.order(groupBy(rows, (row) => JSON.stringify([lines.bot && isJob(row) ? lines.second(row) : id(row), row.kind, isJob(row) && jobOf(row)])))
      .map((use) => {
        const line = { rows: use.rows, whole, lines, mixed };
        const bots = lines.bot && isJob(use.rows[0]) ? lines.order(groupBy(use.rows, (row) => JSON.stringify(row.bot))) : [];
        return bots.length > 1 ? <JobLine key={use.key} {...line} bots={bots} /> : <Line key={use.key} {...line} />;
      })}
  </div>;
}

function Amounts({ rows }: { rows: readonly SpendRow[] }) {
  const spend = spendOf(rows);
  return <>
    <TokenCells rows={rows} />
    <span className={styles.money}><em aria-hidden>API </em><Price kind="api" value={spend.api} /></span>
    <span className={styles.money}><em aria-hidden>Subscription </em><Price kind="subscription" value={spend.subscription} /></span>
  </>;
}
type Names = readonly (readonly [SpendMetric, string])[];
const TOKEN_NAMES: Names = [["tokens", "Total"], ...TOKEN_KINDS.map(({ key, label }) => [key, label] as const)];
const AMOUNTS: Names = [...TOKEN_NAMES, ["api", "API"], ["subscription", "Subscription"]];
const ACCOUNT_AMOUNTS: Names = [...TOKEN_NAMES, ["cost", "Cost"]];
function Columns({ title, sort, onSort, names = AMOUNTS }: {
  title: string; sort: Sort<SpendMetric> | null; onSort: (next: Sort<SpendMetric>) => void; names?: Names;
}) {
  return <div className={`${styles.columns} ${names === ACCOUNT_AMOUNTS ? styles.paid : ""}`} {...{ [MOBILE_CHROME_ATTR]: "sticky" }}><h2>{title}</h2>
    {names.map(([metric, label]) => <SortButton<SpendMetric> key={metric} metric={metric} label={label} sort={sort} onSort={onSort} sorted={styles.sorted} />)}</div>;
}
/** A table's picked column, and that order for its rows and everything inside them. */
function useOrder() {
  const [sort, onSort] = useState<Sort<SpendMetric> | null>(null);
  return { columns: { sort, onSort }, order: useMemo(() => orderBy(sort), [sort]) };
}

/** Whose work a line is: a chat's bot, or a background job and the bot it was for. */
const workOf = (row: SpendRow, bot: BotLabel) =>
  isJob(row) ? <>{jobOf(row)}{row.bot !== null && <small>{bot(row.bot)}</small>}</> : bot(row.bot);

/** A line of a two-amount table that holds others. */
function Parent({ group, of, order, note, children }: { group: Group & { parts: Group[] }; of: string; order: Order; note?: string; children: (part: Group) => ReactNode }) {
  return <details>
    <summary><span><b>{group.name}</b><small>{plural(group.parts.length, of)}{note && ` · ${note}`}</small></span><Amounts rows={group.rows} /></summary>
    <div className={styles.children}>{order(group.parts).map(children)}</div>
  </details>;
}
const hasParts = (group: Group): group is Group & { parts: Group[] } => !!group.parts;

type TableProps = { groups: Group[]; data: WeeklyRetro; bot: BotLabel; account: (row: SpendRow) => string };

function Models({ groups, data, bot, account }: TableProps) {
  const { columns, order } = useOrder();
  const one = (model: Group) => {
    const notes = [model.name === DELETED_CHATS && "Model not recorded", unpriced(model.rows)].filter(Boolean).join(" · ");
    return <details key={model.key}>
      <summary><span>{model.name}{notes && <small>{notes}</small>}</span><Amounts rows={model.rows} /></summary>
      <Inner rows={model.rows} id={(row) => JSON.stringify([row.bot, account(row)])}
        lines={{ order, columns: ["Bot or job", "Account"], bot, first: (row) => workOf(row, bot), second: account }} />
    </details>;
  };
  return <section className={styles.panel} aria-label="By model">
    <Columns title="By model" {...columns} />
    {order(groups).map((model) => hasParts(model) ? <Parent key={model.key} group={model} of="version" order={order}>{one}</Parent> : one(model))}
    <div className={styles.total}><span>Total</span><Amounts rows={data.spend} /></div>
  </section>;
}

function Accounts({ groups, bot }: TableProps) {
  const { columns, order } = useOrder();
  const list = (group: Group, note?: string) => <Inner rows={group.rows} id={(row) => JSON.stringify([row.bot, modelOf(row)])}
    lines={{ order, columns: ["Bot or job", "Model"], bot, first: (row) => workOf(row, bot), second: modelOf }}>{note && <p>{note}</p>}</Inner>;
  const priced = (kind: PricedKind, title: string) => {
    const own = groups.filter((group) => group.rows[0].kind === kind);
    if (!own.length) return null;
    const rows = own.flatMap((group) => group.rows);
    const whole = spendOf(rows)[kind];
    return <>
      <div className={`${styles.group} ${styles.paid}`}><h3>{title}</h3><TokenCells rows={rows} /><span className={styles.money}><em aria-hidden>Cost </em><Price kind={kind} value={whole} /></span></div>
      {order(own).map((account) => {
        const cost = spendOf(account.rows)[kind];
        const bots = new Set(account.rows.map((row) => row.bot).filter(Boolean)).size;
        const missing = unpriced(account.rows);
        return <details key={account.key}>
          <summary className={styles.paid}>
            <span>{account.name}{(bots > 0 || missing) && <small>{[bots > 0 && plural(bots, "bot"), missing].filter(Boolean).join(" · ")}</small>}
              <span aria-hidden className={styles.meter} style={{ color: PRICE_COLOR[kind] }}>
                <i style={{ width: `${shareOf(cost, whole) ?? 0}%` }} /></span></span>
            <TokenCells rows={account.rows} />
            <span className={styles.money}><em aria-hidden>Cost </em><Price kind={kind} value={cost} /></span>
          </summary>
          {list(account, account.rows[0].earlierKey ? "This work was paid by a key that has been replaced since." : undefined)}
        </details>;
      })}
    </>;
  };
  return <section className={styles.panel} aria-label="By account">
    <Columns title="By account" names={ACCOUNT_AMOUNTS} {...columns} />
    {priced("api", "API keys")}
    {priced("subscription", "Subscriptions")}
    {order(groups.filter(({ rows: [row] }) => row.kind === "local" || row.kind === "unknown")).map((other) => {
      const local = other.rows[0].kind === "local";
      return <details key={other.key}>
        <summary className={styles.paid}><span><b>{other.name}</b><small>{local ? plural(total(other.rows, "turns"), "turn") : unpriced(other.rows)}</small></span>
          <TokenCells rows={other.rows} /><span className={`${styles.money} ${styles.missing}`}><em>Cost </em>{MISSING}</span></summary>
        {list(other, local ? undefined : "No account was recorded for this work.")}
      </details>;
    })}
  </section>;
}

type PickBot = (bot: string | null) => void;
/** A bot, or a job that worked for none. Opening a bot picks it for the graph, and picking it again closes it.
 *  An open bot that isn't the picked one is picked first, so its lines stay. Memoized: there can be hundreds. */
const BotRow = memo(function BotRow({ group, job, bot, account, order, picked, onPick }: Omit<TableProps, "groups" | "data"> & {
  group: Group; job: boolean; order: Order; picked: boolean; onPick: PickBot;
}) {
  const [open, setOpen] = useState(false);
  const notes = unpriced(group.rows);
  const pick = (event: MouseEvent) => {
    if (job || !group.name) return;
    event.preventDefault();
    setOpen(!picked);
    onPick(picked ? null : group.key);
  };
  return <details open={open} data-picked={picked || undefined}
    onToggle={(event) => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
    <summary onClick={pick} aria-current={picked || undefined}>
      <span>{job ? group.name : bot(group.name || null)}{notes && <small>{notes}</small>}</span><Amounts rows={group.rows} /></summary>
    <Inner rows={group.rows} id={(row) => JSON.stringify([modelOf(row), account(row)])}
      lines={{ order, columns: ["Model", "Account"], first: modelOf, second: account, noteJob: !job }} />
  </details>;
});

function Bots({ groups, bot, account, picked, onPick }: TableProps & { picked: string | null; onPick: PickBot }) {
  const { columns, order } = useOrder();
  const one = (group: Group, job = false) => <BotRow key={group.key} {...{ group, job, bot, account, order, onPick }} picked={!job && group.key === picked} />;
  return <section className={styles.panel} aria-label="By bot">
    <Columns title="By bot" {...columns} />
    {order(groups).map((group) => {
      const jobs = group.key === NO_BOT;
      return hasParts(group) ? <Parent key={group.key} group={group} of={jobs ? "job" : "bot"} order={order} note={jobs ? "no bot recorded" : undefined}>{(part) => one(part, jobs)}</Parent> : one(group);
    })}
  </section>;
}

/** Keeps the graph's height on the page part around it, for the column names that stay right under it. */
function followHeight(lead: HTMLDivElement | null) {
  const around = lead?.parentElement;
  if (!lead || !around) return;
  const write = () => around.style.setProperty("--lead-height", `${lead.offsetHeight}px`);
  write();
  const resize = new ResizeObserver(write);
  resize.observe(lead);
  return () => { resize.disconnect(); around.style.removeProperty("--lead-height"); };
}

// Memoized: switching views shows another table, it doesn't draw them all again.
const ModelTable = memo(Models);
const AccountTable = memo(Accounts);
const BotTable = memo(Bots);

/** `bot` draws a bot's chip; null is a chat that names no bot. Every table stays mounted, so rows stay open.
 *  `slab` is the page's panel class. */
export function SpendBreakdown({ view, groups, data, providers, bot, botName, slab }: {
  view: SpendView | null; groups: Record<SpendView, Group[]>; data: WeeklyRetro; slab: string; providers: readonly ProviderDescriptor[];
  bot: BotLabel; botName: (slug: string) => string;
}) {
  const account = useCallback((row: SpendRow) => accountOf(row, providers), [providers]);
  const [chosen, onPick] = useState<string | null>(null);
  const rows = data.spend;
  // Other dates or filters can leave the picked bot out.
  const picked = rows.some((row) => row.bot === chosen) ? chosen : null;
  const table = { data, bot, account };
  return <div className={styles.spend} hidden={view === null}>
    {view === "bots" && rows.length > 0 && <div ref={followHeight} className={styles.lead} {...{ [MOBILE_CHROME_ATTR]: "sticky" }}>
      {picked === null ? <UsageOverTime key="usage" timeline={data.usage} title="All tokens" note="Every kind of work" hint="Pick a bot below to see only its tokens" className={slab} />
        : <UsageOverTime key="usage" timeline={botTimeline(data.usage, data.botTokens[picked])} title={`${botName(picked)}’s tokens`}
          onClear={() => onPick(null)} className={slab} />}
    </div>}
    {rows.length ? <>
      <div hidden={view !== "models"}><ModelTable groups={groups.models} {...table} /></div>
      <div hidden={view !== "accounts"}><AccountTable groups={groups.accounts} {...table} /></div>
      <div hidden={view !== "bots"}><BotTable groups={groups.bots} {...table} picked={picked} onPick={onPick} /></div>
    </> : <p className={styles.foot}>No usage recorded for these dates and filters.</p>}
    {rows.length > 0 && <p className={styles.foot}>Includes background work. Turns without a price are excluded from totals.
      Tokens here count all of a bot’s work, so they are higher than Task tokens, which count only work on tasks.
      Total is cache reads, cache writes, fresh input and output. A dash means the provider reported none.</p>}
  </div>;
}
