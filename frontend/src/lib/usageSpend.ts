// TASK-4556: who paid for a period's work, as one flat list. API charges and subscription estimates
// are different kinds of number and are never added together; null is an unknown price, never $0.
import { turnParts, type RetroPart, type RetroTurn } from "./taskRetro";

/** `api` was charged; `subscription` is what the same work would have cost at API prices. */
export type PricedKind = "api" | "subscription";
export type SpendKind = PricedKind | "local" | "unknown";
export type Spend = Record<PricedKind, number | null>;

export type SpendRow = {
  kind: SpendKind;
  path: string | null;
  vendor: string | null;
  /** The API key's name, when its provider has several or the user named it. */
  keyName: string | null;
  /** Paid by a key that this path's current key replaced. */
  earlierKey: boolean;
  /** Null when no model was recorded. */
  model: string | null;
  /** Null for work that names no bot. */
  bot: string | null;
  source: "chat" | "background" | "deleted";
  /** What a background call was for, in plain words. Null when it wasn't recorded, and for other work. */
  job: string | null;
  /** Chat turns, or calls for background work. */
  turns: number;
  unpriced: number;
  cost: number | null;
  tokens: Tokens;
  /** Turns or calls whose tokens weren't all recorded. */
  uncounted: number;
};
/** What adds up to a token total (TASK-5142). Null is not reported, never 0. */
export const TOKEN_METRICS = ["cache_read_tokens", "cache_write_tokens", "fresh_input_tokens", "output_tokens"] as const;
export type TokenMetric = typeof TOKEN_METRICS[number];
/** Fresh input here leaves out cache writes. In recorded usage it includes them: `tokensIn` takes them apart. */
export type Tokens = Record<TokenMetric, number | null>;

export type AccessPathFacts = { kind: SpendKind; vendor: string | null; key_name: string | null; connected_at: string | null };
type Charge = Tokens & { path: string | null; earlier_key: boolean; model: string | null; bot_id?: string | null;
  job?: string | null; calls: number; unpriced: number; cost_usd: string | null; uncounted: number;
  /** Which of the read's time slots these calls were in. */
  slot: number };
/** GET /v1/usage/charges. */
export type UsageCharges = { paths: Record<string, AccessPathFacts>; background: Charge[]; deleted: Charge[];
  /** Recorded bot IDs that aren't a bot today: one renamed since, by its current name, or a deleted one. */
  bots: { renamed: Record<string, string>; deleted: string[] } };

const BILLING: Record<string, PricedKind> = { metered: "api", subscription: "subscription" };
export const billedKind = (billingMode: string): PricedKind | null => BILLING[billingMode] ?? null;

/** Claude's long-context entries ("-1m") were the same model under a second name. */
const modelName = (ref: string | null | undefined) =>
  ref?.split("@", 1)[0].replace(/^(claude-.+)-1m$/, "$1") || null;
const pathOf = (ref: string | null | undefined) => ref?.split("@")[1] || null;
const amount = (raw: number | string | null) => {
  const n = raw === null || raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
export const addAmounts = (a: number | null, b: number | null) => a === null ? b : b === null ? a : a + b;
/** Recorded usage as parts that add up. A provider that doesn't report cache writes records 0 of them, so 0 is null. */
export function tokensIn(from: Record<TokenMetric, number | string | null>): Tokens {
  const fresh = amount(from.fresh_input_tokens);
  const written = fresh === null ? null : Math.min(amount(from.cache_write_tokens) ?? 0, fresh) || null;
  return { cache_read_tokens: amount(from.cache_read_tokens), cache_write_tokens: written,
    fresh_input_tokens: fresh === null ? null : fresh - (written ?? 0), output_tokens: amount(from.output_tokens) };
}

function billedPart<T extends RetroPart>(part: T, paths: UsageCharges["paths"]): T {
  if (billedKind(part.billing_mode)) return part;
  const facts = paths[pathOf(part.model) ?? ""];
  if (facts?.kind !== "api" && facts?.kind !== "subscription") return part;
  return { ...part, billing_mode: facts.kind === "api" ? "metered" : "subscription", vendor: part.vendor ?? facts.vendor };
}
/** A turn that kept no billing facts gets them from the access path that served it. */
export function withBilling(turn: RetroTurn, paths: UsageCharges["paths"]): RetroTurn {
  const billed = billedPart(turn, paths);
  return billed.earlier ? { ...billed, earlier: billedPart(billed.earlier, paths) } : billed;
}

/** `everyone` is false under a bot or role filter: work that names no bot can't match one. */
export function spendRows(
  turns: readonly RetroTurn[], charges: UsageCharges, matches: (bot: string) => boolean, everyone: boolean,
): SpendRow[] {
  const rows = new Map<string, SpendRow>();
  const add = (row: SpendRow) => {
    const key = JSON.stringify([row.kind, row.path, row.earlierKey, row.model, row.bot, row.source, row.job]);
    const seen = rows.get(key);
    if (!seen) { rows.set(key, { ...row }); return; }
    seen.turns += row.turns;
    seen.unpriced += row.unpriced;
    seen.cost = addAmounts(seen.cost, row.cost);
    seen.uncounted += row.uncounted;
    seen.tokens = tokensOf([seen, row]);
  };
  const account = (path: string | null) => {
    const facts = path === null ? undefined : charges.paths[path];
    return { path, kind: facts?.kind ?? "unknown", vendor: facts?.vendor ?? null, keyName: facts?.key_name ?? null };
  };
  // A turn that changed accounts is a turn on each of them.
  for (const turn of turns) for (const part of turnParts(turn)) {
    const path = pathOf(part.model);
    const paid = account(path);
    const since = path === null ? null : charges.paths[path]?.connected_at;
    const cost = amount(part.cost_usd);
    const tokens = tokensIn(part);
    add({ ...paid, kind: billedKind(part.billing_mode) ?? paid.kind, vendor: paid.vendor ?? part.vendor,
      earlierKey: !!since && Date.parse(turn.created_at) < Date.parse(since),
      model: modelName(part.model), bot: turn.bot_id, source: "chat", job: null, turns: 1, unpriced: cost === null ? 1 : 0, cost,
      tokens, uncounted: TOKEN_METRICS.some((key) => key !== "cache_write_tokens" && tokens[key] === null) ? 1 : 0 });
  }
  const charge = (row: Charge, source: "background" | "deleted") => add({
    ...account(row.path), earlierKey: row.earlier_key, model: modelName(row.model), bot: row.bot_id ?? null,
    source, job: row.job ?? null, turns: row.calls, unpriced: row.unpriced, cost: amount(row.cost_usd),
    tokens: tokensIn(row), uncounted: row.uncounted });
  for (const row of charges.background) if (row.bot_id ? matches(row.bot_id) : everyone) charge(row, "background");
  if (everyone) for (const row of charges.deleted) charge(row, "deleted");
  return [...rows.values()];
}

/** API and subscription amounts of some rows, apart. Null when no row of that kind has a price. */
export function spendOf(rows: readonly SpendRow[]): Spend {
  const sum = (kind: PricedKind) => rows.filter((r) => r.kind === kind).reduce<number | null>((n, r) => addAmounts(n, r.cost), null);
  return { api: sum("api"), subscription: sum("subscription") };
}
/** Each kind of token of some rows, added up. */
export const tokensOf = (rows: readonly Pick<SpendRow, "tokens">[]): Tokens =>
  Object.fromEntries(TOKEN_METRICS.map((key) =>
    [key, rows.reduce<number | null>((n, row) => addAmounts(n, row.tokens[key]), null)])) as Tokens;
export const tokenSum = (tokens: Tokens): number | null =>
  TOKEN_METRICS.reduce<number | null>((n, key) => addAmounts(n, tokens[key]), null);
/** The larger of the two amounts, for ranking: they have no meaningful sum. */
export const largerOf = (spend: Spend): number | null =>
  spend.api === null ? spend.subscription : spend.subscription === null ? spend.api : Math.max(spend.api, spend.subscription);
