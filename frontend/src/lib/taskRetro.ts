/** TASK-2019: shared deterministic accounting. Null is unmeasured, not zero. */
import { addAmounts, billedKind, largerOf, tokensIn, tokenSum, type Spend, type SpendRow, type Tokens } from "./usageSpend";
import type { BotTokens, UsageTimeline } from "./usageTimeline";

export const RETRO_METRICS = [
  "cost_usd", "fresh_input_tokens", "cache_read_tokens", "cache_write_tokens",
  "output_tokens", "model_requests",
] as const;
export type RetroMetric = typeof RETRO_METRICS[number];
export type UsageValues = Record<RetroMetric, number | string | null>;
/** Usage on one account. */
export type RetroPart = UsageValues & {
  billing_mode: string; vendor: string | null;
  /** `model@access_path`; null when none was recorded. */
  model: string | null;
};
export type RetroTurn = RetroPart & {
  id: string; bot_id: string; task_ref: string | null; created_at: string;
  ended_at: string | null; attribution_source: string; trigger_message_id: string | null;
  candidate_task_refs: string[]; linked_tasks: string[]; message_kind: string | null;
  /** Used before the turn moved to the bot's fallback account (TASK-4798); not in the turn's own values. */
  earlier?: RetroPart | null;
};
/** What a turn used on each account, first account first. */
export const turnParts = (turn: RetroPart & Pick<RetroTurn, "earlier">): RetroPart[] =>
  turn.earlier ? [turn.earlier, turn] : [turn];
export type RetroTotals = {
  turns: number;
  metrics: Record<RetroMetric, { value: number | null; measured: number; coverage: number | null }>;
  cacheReadPct: number | null;
  /** The cost, API charges and subscription estimates apart (TASK-4556). `metrics.cost_usd` mixes them: only its coverage is for show. */
  spend: Spend;
};
export type RetroProcess = {
  dispatchAt: string | null; firstWorkAt: string | null; firstReviewAt: string | null;
  completedAt: string | null; dispatchToWorkMs: number | null; workToReviewMs: number | null;
  reviewToCompletionMs: number | null; lifetimeMs: number | null;
  reviewDecisions: number; reviewRounds: number; rechecks: number;
  changeRequests: number; findings: number; fixedFindings: number; fixCycles: number | null;
  reopens: number; messages: number | null; gateRuns: null;
};
export type RetroSummary = {
  totals: RetroTotals;
  attribution: { assigned: number; candidates: number; coverage: number | null; missingLinkedTurns: number };
  byBot: Array<{ key: string; totals: RetroTotals }>;
  byRole: Array<{ key: string; totals: RetroTotals }>;
  quota: { estimatedPct: number | null; start: string | null; end: string | null;
    asOf: string | null; pricedCoverage: number | null; reason: string };
};
export type TaskRetro = RetroSummary & {
  task: { shortId: string; title: string; status: string };
  process: RetroProcess; warnings: string[];
};
export type WeeklyRetro = RetroSummary & {
  start: string; end: string; warnings: string[];
  tasks: Array<{ shortId: string; title: string; status: string; totals: RetroTotals }>;
  unattributed: RetroTotals;
  /** Task work over the range, by hour or day (TASK-4821). Adds up to `totals`. */
  timeline: UsageTimeline;
  /** All of `spend`'s tokens over the range, and each bot's own at the same points (TASK-5142). */
  usage: UsageTimeline;
  botTokens: BotTokens;
  /** All matching work, linked to a task or not, with background work and deleted chats (TASK-4556). */
  spend: SpendRow[];
  /** Bots named here that no longer exist, under any name. */
  deletedBots: string[];
};
/** Always true of a retro, whatever was read. Any other warning is about this particular read. */
export const RETRO_NOTES: readonly string[] = [
  "API-equivalent USD is not a subscription invoice. Missing usage stays unmeasured; partial sums are lower bounds.",
  "Attribution coverage is over known candidate turns, not proof all historical task work was captured. Legacy unlinked turns cannot be recovered from prose.",
  "Roles use structured review delivery kind, otherwise current tags (inferred). Combined tags form one bucket; costs are not counted twice.",
];
export type QuotaRead = {
  start: number; end: number; fetched_at: number; utilization_pct: number;
  /** The one Claude subscription this limit belongs to; each has its own. */
  access_path: string;
  /** Every bot's turns on that subscription in the week so far. */
  fleet: { turns: number; priced_turns: number; cost_usd: string | null };
  truncated: boolean;
};

function measured(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const n = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}
/** Largest first, by the larger kind of cost. */
export const byCost = (a: { totals: RetroTotals }, b: { totals: RetroTotals }) =>
  (largerOf(b.totals.spend) ?? -1) - (largerOf(a.totals.spend) ?? -1);
const percent = (n: number, d: number) => d ? Math.round(1000 * n / d) / 10 : null;

export function retroTotals(turns: ReadonlyArray<RetroPart & Pick<RetroTurn, "earlier">>): RetroTotals {
  const parts = turns.flatMap(turnParts);
  const metrics = Object.fromEntries(RETRO_METRICS.map((key) => {
    const values = parts.map((part) => measured(part[key])).filter((v): v is number => v !== null);
    // A turn on two accounts is one turn, measured only when both parts are.
    const complete = turns.filter((turn) => turnParts(turn).every((part) => measured(part[key]) !== null)).length;
    return [key, { value: values.length ? values.reduce((a, b) => a + b, 0) : null,
      measured: complete, coverage: percent(complete, turns.length) }];
  })) as RetroTotals["metrics"];
  // Same measured cohort for numerator AND denominator. No independent partial sums.
  const paired = parts.filter((t) => measured(t.fresh_input_tokens) !== null && measured(t.cache_read_tokens) !== null);
  const fresh = paired.reduce((s, t) => s + measured(t.fresh_input_tokens)!, 0);
  const cached = paired.reduce((s, t) => s + measured(t.cache_read_tokens)!, 0);
  const spend: Spend = { api: null, subscription: null };
  for (const part of parts) {
    const kind = billedKind(part.billing_mode);
    if (kind) spend[kind] = addAmounts(spend[kind], measured(part.cost_usd));
  }
  return { turns: turns.length, metrics, cacheReadPct: percent(cached, cached + fresh), spend };
}

/** What a token total is made of. `metrics` itself keeps fresh input as recorded, with cache writes in it. */
export const tokenParts = ({ metrics }: RetroTotals): Tokens => tokensIn({
  cache_read_tokens: metrics.cache_read_tokens.value, cache_write_tokens: metrics.cache_write_tokens.value,
  fresh_input_tokens: metrics.fresh_input_tokens.value, output_tokens: metrics.output_tokens.value });
export const tokenTotal = (totals: RetroTotals): number | null => tokenSum(tokenParts(totals));

export function canonicalRef(ref: string, aliases: ReadonlyMap<string, string>): string {
  const normalized = /^TASK-\d+$/i.test(ref) ? `TASK-${Number(ref.slice(5))}` : ref;
  return aliases.get(normalized) ?? normalized;
}

export function summarizeRetro(
  assigned: RetroTurn[], candidates: number, missingLinkedTurns: number,
  tags: ReadonlyMap<string, string[]>, quota: QuotaRead | null,
): RetroSummary {
  const group = (key: (turn: RetroTurn) => string) => {
    const groups = new Map<string, RetroTurn[]>();
    for (const turn of assigned) {
      const name = key(turn);
      const list = groups.get(name);
      if (list) list.push(turn); else groups.set(name, [turn]);
    }
    return [...groups].map(([key, turns]) => ({ key, totals: retroTotals(turns) }))
      .sort(byCost);
  };
  const quotaResult: RetroSummary["quota"] = {
    estimatedPct: null, start: null, end: null, asOf: null, pricedCoverage: null,
    reason: "Unavailable: no recorded quota-week snapshot.",
  };
  if (quota) {
    quotaResult.start = new Date(quota.start * 1000).toISOString();
    quotaResult.end = new Date(quota.end * 1000).toISOString();
    quotaResult.asOf = new Date(quota.fetched_at * 1000).toISOString();
    quotaResult.pricedCoverage = percent(quota.fleet.priced_turns, quota.fleet.turns);
    // Only the assigned work done inside the quota week, not its lifetime spend.
    const cohort = assigned.filter((t) => {
      const at = Date.parse(t.created_at);
      return at >= quota.start * 1000 && at < quota.fetched_at * 1000;
    }).flatMap(turnParts).filter((part) =>
      part.billing_mode === "subscription" && !!part.model?.endsWith(`@${quota.access_path}`))
      .map((part) => ({ ...part, earlier: null }));
    const cost = retroTotals(cohort).metrics.cost_usd.value;
    const denominator = measured(quota.fleet.cost_usd);
    // The fleet total is a decimal sum and this one is floating point, so equal
    // spend can differ in the last digits (0.1 + 0.2 > 0.3).
    const share = cost !== null && denominator ? cost / denominator : null;
    if (!quota.truncated && cohort.length && share !== null
        && quota.utilization_pct >= 0 && quota.utilization_pct <= 100 && share <= 1 + 1e-9) {
      quotaResult.estimatedPct = Math.min(share, 1) * quota.utilization_pct;
      quotaResult.reason = "Estimate: recorded task API-equivalent $ / recorded fleet $ on the first Claude subscription × its quota utilization. Not measured task quota; other subscriptions are outside this basis.";
    } else {
      quotaResult.reason = quota.truncated ? "Unavailable: quota-week basis exceeds the read limit."
        : "Unavailable: no priced matching work on the first Claude subscription in this recorded quota week.";
    }
  }
  return {
    totals: retroTotals(assigned),
    attribution: { assigned: assigned.length, candidates,
      coverage: percent(assigned.length, candidates), missingLinkedTurns },
    byBot: group((t) => t.bot_id),
    byRole: group((t) => {
      if (t.message_kind === "REVIEW") return "reviewer (delivery kind)";
      const roles = turnRoles(t, tags);
      return roles.length ? `${roles.join(" + ")} (current tags; inferred)` : "unknown role";
    }),
    quota: quotaResult,
  };
}

/** Exact task links decide a turn's task unless it was explicitly associated:
 * one linked task wins, several leave it ambiguous and charged to none. */
export function withLinks(turn: RetroTurn, linked: readonly string[]): RetroTurn {
  if (!linked.length) return turn;
  const explicit = turn.task_ref !== null && turn.attribution_source === "association";
  return {
    ...turn, linked_tasks: [...linked],
    candidate_task_refs: [...new Set([...turn.candidate_task_refs, ...linked])],
    ...(explicit ? {} : linked.length > 1 ? { task_ref: null, attribution_source: "ambiguous" }
      : { task_ref: linked[0], attribution_source: "task_turn_link" }),
  };
}

/** TASK-2752: the roles the retro groups and filters by. */
export const RETRO_ROLES = ["coder", "coordinator", "reviewer", "arbiter"] as const;
/** A turn's roles from its bot's current tags; a REVIEW delivery is a reviewer turn. */
export function turnRoles(turn: Pick<RetroTurn, "bot_id" | "message_kind">, tags: ReadonlyMap<string, string[]>): string[] {
  if (turn.message_kind === "REVIEW") return ["reviewer"];
  return (tags.get(turn.bot_id) ?? []).filter((tag) => (RETRO_ROLES as readonly string[]).includes(tag)).sort();
}
export type RetroFilter = { bots: string[]; roles: string[] };
/** Keep turns matching every set filter; an empty list means no filter on that field. */
export function retroTurnMatcher(filter: RetroFilter, tags: ReadonlyMap<string, string[]>) {
  return (turn: Pick<RetroTurn, "bot_id" | "message_kind">) =>
    (!filter.bots.length || filter.bots.includes(turn.bot_id))
    && (!filter.roles.length || turnRoles(turn, tags).some((r) => filter.roles.includes(r)));
}

export type ProcessActivity = { type: string; createdAt: string; meta: unknown };
export type ProcessReview = { createdAt: string; verdict: string; round: number | null;
  rechecksReviewId: string | null; findings: Array<{ resolution: string; resolvedAt: string | null;
    resolutionRevision: string | null; resolvedByReviewId: string | null }> };

export function retroProcess(
  createdAt: string, status: string, activities: ProcessActivity[], reviews: ProcessReview[],
  turns: RetroTurn[], messages: number | null,
): RetroProcess {
  const events = [...activities].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const transitions = events.flatMap((e) => {
    const meta = e.meta as { from?: unknown; to?: unknown } | null;
    return e.type === "task.status_changed" && typeof meta?.from === "string" && typeof meta.to === "string"
      ? [{ at: e.createdAt, from: meta.from, to: meta.to }] : [];
  });
  const decisions = reviews.filter((r) => r.verdict !== "COMMENT");
  const findings = reviews.flatMap((r) => r.findings);
  const fixes = findings.filter((f) => f.resolution === "FIXED");
  const fixKeys = fixes.map((f) => f.resolutionRevision ? `revision:${f.resolutionRevision}`
    : f.resolvedByReviewId ? `review:${f.resolvedByReviewId}` : null);
  const dispatchAt = events.find((e) => e.type === "task.dispatched")?.createdAt ?? null;
  const firstWorkAt = turns.map((t) => t.created_at).sort()[0] ?? null;
  const firstReviewAt = transitions.find((t) => t.to === "REVIEW" || t.to === "NEEDS_USER")?.at ?? null;
  const completedAt = status === "COMPLETED" ? transitions.filter((t) => t.to === "COMPLETED").at(-1)?.at ?? null : null;
  const duration = (a: string | null, b: string | null) => {
    if (!a || !b) return null;
    const ms = Date.parse(b) - Date.parse(a);
    return Number.isFinite(ms) && ms >= 0 ? ms : null;
  };
  return {
    dispatchAt, firstWorkAt, firstReviewAt, completedAt,
    dispatchToWorkMs: duration(dispatchAt, firstWorkAt), workToReviewMs: duration(firstWorkAt, firstReviewAt),
    reviewToCompletionMs: duration(firstReviewAt, completedAt), lifetimeMs: duration(createdAt, completedAt),
    reviewDecisions: decisions.length,
    reviewRounds: decisions.filter((r) => r.round !== 2 && !r.rechecksReviewId).length,
    rechecks: decisions.filter((r) => r.round === 2 || r.rechecksReviewId).length,
    changeRequests: decisions.filter((r) => r.verdict === "REQUEST_CHANGES").length,
    findings: findings.length, fixedFindings: findings.filter((f) => f.resolution === "FIXED").length,
    fixCycles: fixKeys.some((key) => key === null) ? null : new Set(fixKeys).size,
    reopens: transitions.filter((t) => ["REVIEW", "NEEDS_USER", "COMPLETED"].includes(t.from)
      && ["IN_PROGRESS", "QUEUED", "BUG"].includes(t.to)).length,
    messages, gateRuns: null,
  };
}
