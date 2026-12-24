/** TASK-2019: shared deterministic accounting. Null is unmeasured, not zero. */
export const RETRO_METRICS = [
  "cost_usd", "fresh_input_tokens", "cache_read_tokens", "cache_write_tokens",
  "output_tokens", "model_requests",
] as const;
export type RetroMetric = typeof RETRO_METRICS[number];
export type UsageValues = Record<RetroMetric, number | string | null>;
export type RetroTurn = UsageValues & {
  id: string; bot_id: string; task_ref: string | null; created_at: string;
  ended_at: string | null; attribution_source: string; trigger_message_id: string | null;
  candidate_task_refs: string[]; linked_tasks: string[]; message_kind: string | null;
  billing_mode: string; vendor: string | null;
};
export type RetroTotals = {
  turns: number;
  metrics: Record<RetroMetric, { value: number | null; measured: number; coverage: number | null }>;
  cacheReadPct: number | null;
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
};
/** Always true of a retro, whatever was read. Any other warning is about this particular read. */
export const RETRO_NOTES: readonly string[] = [
  "API-equivalent USD is not a subscription invoice. Missing usage stays unmeasured; partial sums are lower bounds.",
  "Attribution coverage is over known candidate turns, not proof all historical task work was captured. Legacy unlinked turns cannot be recovered from prose.",
  "Roles use structured review delivery kind, otherwise current tags (inferred). Combined tags form one bucket; costs are not counted twice.",
];
export type QuotaRead = {
  start: number; end: number; fetched_at: number; utilization_pct: number;
  turns: RetroTurn[]; truncated: boolean;
};

function measured(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const n = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}
const percent = (n: number, d: number) => d ? Math.round(1000 * n / d) / 10 : null;

export function retroTotals(turns: readonly UsageValues[]): RetroTotals {
  const metrics = Object.fromEntries(RETRO_METRICS.map((key) => {
    const values = turns.map((turn) => measured(turn[key])).filter((v): v is number => v !== null);
    return [key, { value: values.length ? values.reduce((a, b) => a + b, 0) : null,
      measured: values.length, coverage: percent(values.length, turns.length) }];
  })) as RetroTotals["metrics"];
  // Same measured cohort for numerator AND denominator. No independent partial sums.
  const paired = turns.filter((t) => measured(t.fresh_input_tokens) !== null && measured(t.cache_read_tokens) !== null);
  const fresh = paired.reduce((s, t) => s + measured(t.fresh_input_tokens)!, 0);
  const cached = paired.reduce((s, t) => s + measured(t.cache_read_tokens)!, 0);
  return { turns: turns.length, metrics, cacheReadPct: percent(cached, cached + fresh) };
}

export function canonicalRef(ref: string, aliases: ReadonlyMap<string, string>): string {
  const normalized = /^TASK-\d+$/i.test(ref) ? `TASK-${Number(ref.slice(5))}` : ref;
  return aliases.get(normalized) ?? normalized;
}

export function summarizeRetro(
  assigned: RetroTurn[], candidates: number, missingLinkedTurns: number,
  tags: ReadonlyMap<string, string[]>, quota: QuotaRead | null,
  taskRef?: string, window?: { start: string; end: string },
  match: (turn: RetroTurn) => boolean = () => true,
): RetroSummary {
  const group = (key: (turn: RetroTurn) => string) => {
    const groups = new Map<string, RetroTurn[]>();
    for (const turn of assigned) {
      const name = key(turn);
      const list = groups.get(name);
      if (list) list.push(turn); else groups.set(name, [turn]);
    }
    return [...groups].map(([key, turns]) => ({ key, totals: retroTotals(turns) }))
      .sort((a, b) => (b.totals.metrics.cost_usd.value ?? -1) - (a.totals.metrics.cost_usd.value ?? -1));
  };
  const quotaResult: RetroSummary["quota"] = {
    estimatedPct: null, start: null, end: null, asOf: null, pricedCoverage: null,
    reason: "Unavailable: no recorded quota-week snapshot.",
  };
  if (quota) {
    quotaResult.start = new Date(quota.start * 1000).toISOString();
    quotaResult.end = new Date(quota.end * 1000).toISOString();
    quotaResult.asOf = new Date(quota.fetched_at * 1000).toISOString();
    const subscription = quota.turns.filter((t) => t.vendor === "anthropic" && t.billing_mode === "subscription");
    const fleet = retroTotals(subscription);
    quotaResult.pricedCoverage = fleet.metrics.cost_usd.coverage;
    // Task lifetime uses its same-quota-week slice, not its lifetime spend.
    const cohort = subscription.filter((t) => taskRef ? t.task_ref === taskRef
      : (!window || t.created_at >= window.start && t.created_at < window.end) && t.task_ref !== null && match(t));
    const cost = retroTotals(cohort).metrics.cost_usd.value;
    const denominator = fleet.metrics.cost_usd.value;
    if (!quota.truncated && cohort.length && cost !== null && denominator !== null && denominator > 0
        && quota.utilization_pct >= 0 && quota.utilization_pct <= 100 && cost <= denominator) {
      quotaResult.estimatedPct = cost / denominator * quota.utilization_pct;
      quotaResult.reason = "Estimate: recorded task API-equivalent $ / recorded visible-user fleet subscription $ × quota utilization. Not measured task quota; other users/private bots are outside this basis.";
    } else {
      quotaResult.reason = quota.truncated ? "Unavailable: quota-week basis exceeds the read limit."
        : "Unavailable: no priced matching Anthropic-subscription work in this recorded quota week.";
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
  const firstReviewAt = transitions.find((t) => t.to === "REVIEW")?.at ?? null;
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
    reopens: transitions.filter((t) => ["REVIEW", "COMPLETED"].includes(t.from)
      && ["IN_PROGRESS", "QUEUED", "BUG"].includes(t.to)).length,
    messages, gateRuns: null,
  };
}
