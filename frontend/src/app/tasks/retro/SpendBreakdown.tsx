"use client";

// TASK-4556: who spent what: by model, by account (API key or subscription) and by bot.
// Layout approved as "Usage by model, account and bot", revision 2.

import { useState, type ReactNode } from "react";
import { accountLabel, useProviders, type ProviderDescriptor } from "@/app/providers/useProviders";
import { displayVendor, namedAccessPathLabel, OLLAMA_CLOUD, providerDisplayName } from "@/app/models/modelProviders";
import { formatModelName } from "@/app/chat/modelLabel";
import { largerOf, spendOf, type PricedKind, type SpendRow } from "@/lib/usageSpend";
import { PRICE_COLOR, Price } from "./prices";
import { plural, shareOf } from "./weeklyRetroRows";
import styles from "./SpendBreakdown.module.css";

type View = "accounts" | "bots";
type Group = { name: string; rows: SpendRow[] };

function groupBy(rows: SpendRow[], name: (row: SpendRow) => string): Group[] {
  const groups = new Map<string, SpendRow[]>();
  for (const row of rows) {
    const key = name(row);
    const seen = groups.get(key);
    if (seen) seen.push(row); else groups.set(key, [row]);
  }
  const rank = (group: Group) => largerOf(spendOf(group.rows)) ?? -1;
  return [...groups].map(([key, own]) => ({ name: key, rows: own })).sort((a, b) => rank(b) - rank(a));
}

const DELETED = "Deleted chats";
const modelOf = (row: SpendRow) => row.source === "deleted" ? DELETED : formatModelName(row.model) ?? "Model not recorded";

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

/** Work with no dollar amount, in words: "3 turns unpriced · 12 turns local". */
function unpriced(rows: SpendRow[]): string {
  const count = (keep: (row: SpendRow) => boolean, of: "turns" | "unpriced") =>
    rows.filter(keep).reduce((n, row) => n + row[of], 0);
  const turns = count((r) => r.source !== "background", "unpriced");
  const calls = count((r) => r.source === "background", "unpriced");
  const local = count((r) => r.kind === "local" && !onOllamaCloud(r), "turns");
  const cloud = count(onOllamaCloud, "turns");
  return [turns && `${plural(turns, "turn")} unpriced`, calls && `${plural(calls, "background call")} unpriced`,
    local && `${plural(local, "turn")} local`, cloud && `${plural(cloud, "turn")} on ${providerDisplayName(OLLAMA_CLOUD)}`].filter(Boolean).join(" · ");
}

/** What an opened model, account or bot lists: one line per use, background work apart. */
function Items({ rows, by, children }: { rows: SpendRow[]; by: (row: SpendRow) => string; children: (rows: SpendRow[]) => ReactNode }) {
  return <>{groupBy(rows, (row) => JSON.stringify([by(row), modelOf(row), row.kind, row.source === "background"]))
    .map((group) => <div key={group.name} className={styles.item}>{children(group.rows)}<Figure rows={group.rows} /></div>)}</>;
}
function Figure({ rows }: { rows: SpendRow[] }) {
  const { kind } = rows[0];
  const spend = spendOf(rows);
  const missing = rows.reduce((n, row) => n + row.unpriced, 0);
  if (kind === "local" || kind === "unknown" || spend[kind] === null) {
    const total = rows.reduce((n, row) => n + row.turns, 0);
    return <small>{plural(total, rows[0].source === "background" ? "call" : "turn")}{missing > 0 && kind !== "local" && " unpriced"}</small>;
  }
  return <span className={styles.money}><Price kind={kind} value={spend[kind]} />{missing > 0 && <small>{unpriced(rows)}</small>}</span>;
}
const Work = ({ row, account }: { row: SpendRow; account?: string }) => {
  const notes = [account, row.source === "background" && "Background", row.source === "deleted" && "Model not recorded"].filter(Boolean);
  return <span>{modelOf(row)}{notes.length > 0 && <small>{notes.join(" · ")}</small>}</span>;
};

function Models({ rows, bot }: { rows: SpendRow[]; bot: (slug: string | null) => ReactNode }) {
  const { providers } = useProviders();
  const total = spendOf(rows);
  const account = (row: SpendRow) => accountOf(row, providers ?? []);
  return <section className={`${styles.panel} ${styles.models}`} aria-label="By model">
    <div className={styles.columns}><h2>By model</h2><span>API</span><span>Subscription</span></div>
    {groupBy(rows, modelOf).map((model) => {
      const spend = spendOf(model.rows);
      const notes = [model.name === DELETED && "Model not recorded", unpriced(model.rows)].filter(Boolean).join(" · ");
      return <details key={model.name}>
        <summary>
          <span>{model.name}{notes && <small className={styles.note}>{notes}</small>}</span>
          <span className={styles.money}><Price kind="api" value={spend.api} /></span>
          <span className={styles.money}><Price kind="subscription" value={spend.subscription} /></span>
        </summary>
        <div className={styles.inner}><Items rows={model.rows} by={(row) => JSON.stringify([row.bot, account(row)])}>
          {([row]) => <><span>{bot(row.bot)}</span>
            <span>{account(row)}{row.source === "background" && <small>Background</small>}</span></>}
        </Items></div>
      </details>;
    })}
    <div className={styles.total}><span>Total</span>
      <span className={styles.money}><Price kind="api" value={total.api} /></span>
      <span className={styles.money}><Price kind="subscription" value={total.subscription} /></span></div>
  </section>;
}

function Accounts({ rows, bot }: { rows: SpendRow[]; bot: (slug: string | null) => ReactNode }) {
  const { providers } = useProviders();
  const list = (group: Group) => <Items rows={group.rows} by={(row) => row.bot ?? ""}>
    {([row]) => <><span>{bot(row.bot)}</span><Work row={row} /></>}
  </Items>;
  const priced = (kind: PricedKind, title: string) => {
    const own = rows.filter((row) => row.kind === kind);
    if (!own.length) return null;
    const total = spendOf(own)[kind];
    return <>
      <div className={`${styles.line} ${styles.group}`}><h3>{title}</h3><span className={styles.money}><Price kind={kind} value={total} /></span></div>
      {groupBy(own, (row) => accountOf(row, providers ?? [])).map((account) => {
        const cost = spendOf(account.rows)[kind];
        const bots = new Set(account.rows.map((row) => row.bot).filter(Boolean)).size;
        const missing = unpriced(account.rows);
        return <details key={account.name}>
          <summary>
            <span>{account.name}{missing && <small>{missing}</small>}
              <span aria-hidden className={styles.meter} style={{ color: PRICE_COLOR[kind] }}>
                <i style={{ width: `${shareOf(cost, total) ?? 0}%` }} /></span></span>
            <small className={styles.counts}>{bots > 0 && plural(bots, "bot")}</small>
            <span className={styles.money}><Price kind={kind} value={cost} /></span>
          </summary>
          <div className={styles.inner}>
            {account.rows[0].earlierKey && <p>This work was paid by a key that has been replaced since.</p>}
            {list(account)}
          </div>
        </details>;
      })}
    </>;
  };
  return <section className={`${styles.panel} ${styles.accounts}`} aria-label="By account">
    <header><h2>By account</h2></header>
    {priced("api", "API keys")}
    {priced("subscription", "Subscriptions")}
    {groupBy(rows.filter((row) => row.kind === "local" || row.kind === "unknown"), (row) => accountOf(row, [])).map((other) =>
      <details key={other.name} className={styles.other}>
        <summary><b>{other.name}</b><small>{other.rows[0].kind === "local"
          ? plural(other.rows.reduce((n, row) => n + row.turns, 0), "turn") : unpriced(other.rows)}</small></summary>
        <div className={styles.inner}>
          {other.rows[0].kind !== "local" && <p>No account was recorded for this work.</p>}
          {list(other)}
        </div>
      </details>)}
  </section>;
}

function Bots({ rows, bot }: { rows: SpendRow[]; bot: (slug: string | null) => ReactNode }) {
  const { providers } = useProviders();
  return <section className={`${styles.panel} ${styles.bots}`} aria-label="By bot">
    <div className={styles.columns}><h2>By bot</h2><span>API</span><span>Subscription</span></div>
    {groupBy(rows, (row) => row.bot ?? "").map((group) => {
      const spend = spendOf(group.rows);
      const notes = unpriced(group.rows);
      return <details key={group.name}>
        <summary>
          <span>{bot(group.name || null)}{notes && <small>{notes}</small>}</span>
          <span className={styles.money}><Price kind="api" value={spend.api} /></span>
          <span className={styles.money}><Price kind="subscription" value={spend.subscription} /></span>
        </summary>
        <div className={styles.inner}><Items rows={group.rows} by={(row) => accountOf(row, providers ?? [])}>
          {([row]) => <Work row={row} account={accountOf(row, providers ?? [])} />}
        </Items></div>
      </details>;
    })}
  </section>;
}

/** `bot` draws a bot's chip; null is work that names no bot. */
export function SpendBreakdown({ rows, bot }: { rows: SpendRow[]; bot: (slug: string | null) => ReactNode }) {
  const [view, setView] = useState<View>("accounts"); // narrow panes show one of the two
  if (!rows.length) return null;
  return <div className={styles.spend} data-view={view}>
    <Models rows={rows} bot={bot} />
    <div className={styles.switches} role="group" aria-label="View usage">
      {([["accounts", "By account"], ["bots", "By bot"]] as const).map(([key, label]) =>
        <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>)}
    </div>
    <div className={styles.duo}>
      <Accounts rows={rows} bot={bot} />
      <Bots rows={rows} bot={bot} />
    </div>
    <p className={styles.foot}>Includes background work. Turns without a price are excluded from totals.</p>
  </div>;
}
