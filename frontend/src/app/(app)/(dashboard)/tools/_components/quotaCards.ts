import type { ProviderUsage, UsageLimit } from "@/app/chat/useUsage";

export function isUsageProblem(status: string): boolean {
  return ["error", "unauthorized", "rate_limited", "stale", "usage_stale"].includes(status);
}

/** The limits worth a row: a used share, or credit that comes with a subscription. */
export function shownLimits(provider: ProviderUsage): UsageLimit[] {
  return provider.limits.filter((limit) => limit.used_pct != null || (limit.id === "credit_balance" && limit.limit != null));
}

/** Accounts Home shows: each with a limit, a balance or a problem. */
export function quotaProviders(providers: ProviderUsage[], inactive: Set<string>): ProviderUsage[] {
  return providers.filter((provider) => !inactive.has(provider.provider) && (shownLimits(provider).length > 0 ||
    provider.kind === "balance" || provider.kind === "spend" || isUsageProblem(provider.status))).sort(byAccount);
}

/** By name, and a provider's keys by theirs. */
export const byAccount = (a: ProviderUsage, b: ProviderUsage) =>
  Number(isUsageProblem(b.status)) - Number(isUsageProblem(a.status))
  || a.display_name.localeCompare(b.display_name)
  || (a.key?.name ?? "").localeCompare(b.key?.name ?? "", undefined, { numeric: true }) || (a.key?.number ?? 1) - (b.key?.number ?? 1);

/** The canonical window is authoritative when a generic label contradicts it. */
export function quotaLimitLabel(limit: UsageLimit): string {
  if (!/^\d+[- ]hour limit$/i.test(limit.label)) return limit.label;
  if (limit.window === "7d") return "Weekly limit";
  const hours = /^(\d+)h$/.exec(limit.window ?? "");
  if (hours) return `${hours[1]}-hour limit`;
  const days = /^(\d+)d$/.exec(limit.window ?? "");
  if (days) return `${days[1]}-day limit`;
  return limit.label;
}
