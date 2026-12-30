"use client";

// TASK-4556: who spent what: by model, by account (API key or subscription) and by bot.
// Layout approved as "Usage: Overview, Models, Accounts, Bots", version 5.

import { memo, useCallback, type CSSProperties, type ReactNode } from "react";
import { accountLabel, type ProviderDescriptor } from "@/app/providers/useProviders";
import { displayVendor, namedAccessPathLabel, OLLAMA_CLOUD, providerDisplayName } from "@/app/models/modelProviders";
import { formatModelName } from "@/app/chat/modelLabel";
import { largerOf, spendOf, type PricedKind, type Spend, type SpendRow } from "@/lib/usageSpend";
import { PRICE_COLOR, Price } from "./prices";
import { MISSING, count, percentText, plural, shareOf, type CostItem } from "./weeklyRetroRows";
import styles from "./SpendBreakdown.module.css";

export type SpendView = "models" | "accounts" | "bots";
/** A line of a view's table. One line can hold several, each opening on its own: the bots that no longer
 *  exist, the jobs that work for no bot, the dated versions of a model. */
type Group = { key: string; name: string; rows: SpendRow[]; parts?: Group[] };
type BotLabel = (slug: string | null) => ReactNode;
/** What a row's expanded lines show first and second, and the names of those columns. */
type Lines = { columns: [string, string]; first: (row: SpendRow) => ReactNode; second: (row: SpendRow) => string;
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

const total = (rows: readonly SpendRow[], of: "turns" | "unpriced") => rows.reduce((n, row) => n + row[of], 0);

/** Work with no dollar amount, in words: "3 turns unpriced · 12 turns local". */
function unpriced(rows: readonly SpendRow[]): string {
  const turns = total(rows.filter((r) => r.source !== "background"), "unpriced");
  const calls = total(rows.filter((r) => r.source === "background"), "unpriced");
  const local = total(rows.filter((r) => r.kind === "local" && !onOllamaCloud(r)), "turns");
  const cloud = total(rows.filter(onOllamaCloud), "turns");
  return [turns && `${plural(turns, "turn")} unpriced`, calls && `${plural(calls, "background call")} unpriced`,
    local && `${plural(local, "turn")} local`, cloud && `${plural(cloud, "turn")} on ${providerDisplayName(OLLAMA_CLOUD)}`].filter(Boolean).join(" · ");
}

const unitOf = (rows: readonly SpendRow[]) => rows[0].source === "background" ? "call" : "turn";
const SHARE_OF: Record<PricedKind, string> = { api: "API charges", subscription: "subscription estimates" };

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
    <span className={styles.qty}>{count(total(rows, "turns"))}<em className={mixed ? styles.mixed : undefined}> {unitOf(rows)}{total(rows, "turns") !== 1 && "s"}</em></span>
    <span className={`${styles.unpriced} ${missing ? "" : styles.none}`}>{missing ? count(missing) : MISSING}<em> unpriced</em></span>
    <span className={styles.fraction} title={kind ? `Share of this row’s ${SHARE_OF[kind]}` : undefined}
      style={kind ? { "--value": `${share ?? 0}%`, "--ink": PRICE_COLOR[kind] } as CSSProperties : undefined}>
      <i aria-hidden />{share === null ? MISSING : percentText(share)}</span>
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
  return <div className={styles.inner}>
    {children}
    <div className={styles.itemhead}>
      {lines.columns.map((name) => <span key={name}>{name}</span>)}
      <span>{mixed ? "Volume" : units.has("call") ? "Calls" : "Turns"}</span>
      <span>Unpriced</span><span>Cost share</span><span>Cost</span>
    </div>
    {groupBy(rows, (row) => JSON.stringify([lines.bot && isJob(row) ? lines.second(row) : id(row), row.kind, isJob(row) && jobOf(row)]))
      .map((use) => {
        const line = { rows: use.rows, whole, lines, mixed };
        const bots = lines.bot && isJob(use.rows[0]) ? groupBy(use.rows, (row) => JSON.stringify(row.bot)) : [];
        return bots.length > 1 ? <JobLine key={use.key} {...line} bots={bots} /> : <Line key={use.key} {...line} />;
      })}
  </div>;
}

function Amounts({ spend }: { spend: Spend }) {
  return <>
    <span className={styles.money}><Price kind="api" value={spend.api} /></span>
    <span className={styles.money}><Price kind="subscription" value={spend.subscription} /></span>
  </>;
}
const Columns = ({ title }: { title: string }) =>
  <div className={styles.columns}><h2>{title}</h2><span>API</span><span>Subscription</span></div>;

/** Whose work a line is: a chat's bot, or a background job and the bot it was for. */
const workOf = (row: SpendRow, bot: BotLabel) =>
  isJob(row) ? <>{jobOf(row)}{row.bot !== null && <small>{bot(row.bot)}</small>}</> : bot(row.bot);

/** A line of a two-amount table that holds others. */
function Parent({ group, of, note, children }: { group: Group & { parts: Group[] }; of: string; note?: string; children: (part: Group) => ReactNode }) {
  return <details>
    <summary><span><b>{group.name}</b><small>{plural(group.parts.length, of)}{note && ` · ${note}`}</small></span><Amounts spend={spendOf(group.rows)} /></summary>
    <div className={styles.children}>{group.parts.map(children)}</div>
  </details>;
}
const hasParts = (group: Group): group is Group & { parts: Group[] } => !!group.parts;

type TableProps = { groups: Group[]; rows: SpendRow[]; bot: BotLabel; account: (row: SpendRow) => string };

function Models({ groups, rows, bot, account }: TableProps) {
  const one = (model: Group) => {
    const notes = [model.name === DELETED_CHATS && "Model not recorded", unpriced(model.rows)].filter(Boolean).join(" · ");
    return <details key={model.key}>
      <summary><span>{model.name}{notes && <small>{notes}</small>}</span><Amounts spend={spendOf(model.rows)} /></summary>
      <Inner rows={model.rows} id={(row) => JSON.stringify([row.bot, account(row)])}
        lines={{ columns: ["Bot or job", "Account"], bot, first: (row) => workOf(row, bot), second: account }} />
    </details>;
  };
  return <section className={styles.panel} aria-label="By model">
    <Columns title="By model" />
    {groups.map((model) => hasParts(model) ? <Parent key={model.key} group={model} of="version">{one}</Parent> : one(model))}
    <div className={styles.total}><span>Total</span><Amounts spend={spendOf(rows)} /></div>
  </section>;
}

function Accounts({ groups, bot }: TableProps) {
  const list = (group: Group, note?: string) => <Inner rows={group.rows} id={(row) => JSON.stringify([row.bot, modelOf(row)])}
    lines={{ columns: ["Bot or job", "Model"], bot, first: (row) => workOf(row, bot), second: modelOf }}>{note && <p>{note}</p>}</Inner>;
  const priced = (kind: PricedKind, title: string) => {
    const own = groups.filter((group) => group.rows[0].kind === kind);
    if (!own.length) return null;
    const whole = spendOf(own.flatMap((group) => group.rows))[kind];
    return <>
      <div className={styles.group}><h3>{title}</h3><span className={styles.money}><Price kind={kind} value={whole} /></span></div>
      {own.map((account) => {
        const cost = spendOf(account.rows)[kind];
        const bots = new Set(account.rows.map((row) => row.bot).filter(Boolean)).size;
        const missing = unpriced(account.rows);
        return <details key={account.key} className={styles.account}>
          <summary>
            <span>{account.name}{missing && <small>{missing}</small>}
              <span aria-hidden className={styles.meter} style={{ color: PRICE_COLOR[kind] }}>
                <i style={{ width: `${shareOf(cost, whole) ?? 0}%` }} /></span></span>
            <small className={styles.counts}>{bots > 0 && plural(bots, "bot")}</small>
            <span className={styles.money}><Price kind={kind} value={cost} /></span>
          </summary>
          {list(account, account.rows[0].earlierKey ? "This work was paid by a key that has been replaced since." : undefined)}
        </details>;
      })}
    </>;
  };
  return <section className={styles.panel} aria-label="By account">
    <header><h2>By account</h2></header>
    {priced("api", "API keys")}
    {priced("subscription", "Subscriptions")}
    {groups.filter(({ rows: [row] }) => row.kind === "local" || row.kind === "unknown").map((other) => {
      const local = other.rows[0].kind === "local";
      return <details key={other.key} className={styles.other}>
        <summary><b>{other.name}</b><small>{local ? plural(total(other.rows, "turns"), "turn") : unpriced(other.rows)}</small></summary>
        {list(other, local ? undefined : "No account was recorded for this work.")}
      </details>;
    })}
  </section>;
}

function Bots({ groups, bot, account }: TableProps) {
  const one = (group: Group, job = false) => {
    const notes = unpriced(group.rows);
    return <details key={group.key}>
      <summary><span>{job ? group.name : bot(group.name || null)}{notes && <small>{notes}</small>}</span><Amounts spend={spendOf(group.rows)} /></summary>
      <Inner rows={group.rows} id={(row) => JSON.stringify([modelOf(row), account(row)])}
        lines={{ columns: ["Model", "Account"], first: modelOf, second: account, noteJob: !job }} />
    </details>;
  };
  return <section className={styles.panel} aria-label="By bot">
    <Columns title="By bot" />
    {groups.map((group) => {
      const jobs = group.key === NO_BOT;
      return hasParts(group) ? <Parent key={group.key} group={group} of={jobs ? "job" : "bot"} note={jobs ? "no bot recorded" : undefined}>{(part) => one(part, jobs)}</Parent> : one(group);
    })}
  </section>;
}

// Memoized: switching views shows another table, it doesn't draw them all again.
const TABLES = [{ view: "models", Table: memo(Models) }, { view: "accounts", Table: memo(Accounts) }, { view: "bots", Table: memo(Bots) }] as const;

/** `bot` draws a bot's chip; null is a chat that names no bot. Every table stays mounted, so rows stay open. */
export function SpendBreakdown({ view, groups, rows, providers, bot }: {
  view: SpendView | null; groups: Record<SpendView, Group[]>; rows: SpendRow[]; providers: readonly ProviderDescriptor[]; bot: BotLabel;
}) {
  const account = useCallback((row: SpendRow) => accountOf(row, providers), [providers]);
  return <div className={styles.spend} hidden={view === null}>
    {rows.length ? TABLES.map(({ view: own, Table }) => <div key={own} hidden={view !== own}>
      <Table groups={groups[own]} rows={rows} bot={bot} account={account} />
    </div>) : <p className={styles.foot}>No usage recorded for these dates and filters.</p>}
    {rows.length > 0 && <p className={styles.foot}>Includes background work. Turns without a price are excluded from totals.</p>}
  </div>;
}
