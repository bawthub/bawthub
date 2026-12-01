import type { ProviderUsage, UsageLimit } from "@/app/chat/useUsage";

export type QuotaCard = { provider: ProviderUsage; limits: UsageLimit[] };

export function isUsageProblem(status: string): boolean {
  return ["error", "unauthorized", "rate_limited", "stale", "usage_stale"].includes(status);
}

/** Keep a provider's windows together, but retain a card for credential failures. */
export function quotaCards(providers: ProviderUsage[], inactive: Set<string>): QuotaCard[] {
  return providers
    .filter((provider) => !inactive.has(provider.provider))
    .sort((a, b) => Number(isUsageProblem(b.status)) - Number(isUsageProblem(a.status))
      || a.display_name.localeCompare(b.display_name))
    .flatMap<QuotaCard>((provider) => {
      const limits = provider.limits.filter((limit) =>
        limit.used_pct != null || (limit.id === "credit_balance" && limit.limit != null));
      return limits.length || provider.kind === "balance" || provider.kind === "spend" || isUsageProblem(provider.status)
        ? [{ provider, limits }] : [];
    });
}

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
