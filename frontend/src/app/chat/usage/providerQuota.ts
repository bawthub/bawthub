import type { ProviderUsage, UsageBalance, UsageLimit } from "../useUsage";

/** Counted turns since the anchor with no recorded cost (anchored estimates only). */
export function uncountedTurns(balance: UsageBalance): number {
  return balance.source === "bawt_recorded_estimate" ? balance.unpriced_turns ?? 0 : 0;
}

/** "1 turn uncounted" / "3 turns uncounted", or null when every turn is priced. */
export function uncountedTurnsNote(balance: UsageBalance): string | null {
  const n = uncountedTurns(balance);
  return n > 0 ? `${n} turn${n === 1 ? "" : "s"} uncounted` : null;
}

/** "$52.60 left", or "≈ $52.60 left · 1 turn uncounted" when uncounted turns
 * make the remainder an upper estimate. One wording for every balance surface. */
export function balanceLeftText(balance: UsageBalance): string {
  const note = uncountedTurnsNote(balance);
  return note ? `≈ ${formatUsd(balance.remaining_usd)} left · ${note}` : `${formatUsd(balance.remaining_usd)} left`;
}

/** Popover/details caveat explaining what uncounted turns mean, or null. */
export function uncountedTurnsDetail(balance: UsageBalance): string | null {
  const n = uncountedTurns(balance);
  if (n <= 0) return null;
  return `${n === 1 ? "1 turn" : `${n} turns`} since the balance was set had no recorded cost and ${n === 1 ? "is" : "are"} not subtracted, so the real balance may be lower. This happens when a model has no known price or a turn's token counts never arrived. Refreshing doesn't add them.`;
}

/** Send the actual turn route; never infer an account from the model vendor.
 *  An old non-endpoint model gets an unknown path rather than borrowing the
 *  bot's current subscription after a model switch. No model -> current bot.
 */
export function usageAccessPath(model: string | null | undefined, frozenKey?: string | null): string | null {
  if (frozenKey) return frozenKey;
  if (!model) return null;
  const at = model.lastIndexOf("@");
  return at > 0 && at < model.length - 1 ? model.slice(at + 1).trim().toLowerCase() : "unknown";
}

export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `$${value.toLocaleString(undefined, { minimumFractionDigits: value > 0 && value < 0.01 ? 3 : 2, maximumFractionDigits: value > 0 && value < 0.01 ? 4 : 2 })}`;
}

/** A balance on a phone-width row: whole dollars from $100 up. */
export function formatUsdShort(value: number): string {
  return Math.abs(value) >= 100 ? `$${Math.round(value).toLocaleString()}` : formatUsd(value);
}

const mostUsed = (limits: UsageLimit[]) => limits.reduce<UsageLimit | null>(
  (best, limit) => !best || limit.used_pct! > best.used_pct! ? limit : best,
  null,
);

/** Banner quota windows, in display order: the 5-hour session window and the
 * weekly window, each only when the provider reports it. Weekly prefers the
 * all-models window (`weekly_all`) over model-scoped ones, which stay in the
 * popover. Identity is the reported duration (`window`), never the label or
 * the provider's `active`/binding flag. A provider with neither falls back to
 * its most-used active window, then most-used window. Null usage is unknown,
 * never 0%. */
export function bannerQuotas(data: ProviderUsage | null): UsageLimit[] {
  if (!data?.available) return [];
  const limits = data.limits.filter((limit) => limit.used_pct != null && Number.isFinite(limit.used_pct));
  const session = mostUsed(limits.filter((limit) => limit.window === "5h"));
  const weeklies = limits.filter((limit) => limit.window === "7d");
  const weekly = weeklies.find((limit) => limit.id === "weekly_all") ?? mostUsed(weeklies);
  const shown = [session, weekly].filter((limit): limit is UsageLimit => limit != null);
  if (shown.length) return shown;
  const active = limits.filter((limit) => limit.active);
  const fallback = mostUsed(active.length ? active : limits);
  return fallback ? [fallback] : [];
}

/** TASK-3062: a quota window in words for the receipt line ("week 49%", "5 h 12%"). */
export function quotaWindowWord(window: string | null | undefined): string {
  if (!window) return "";
  if (window === "7d") return "week ";
  return `${window.replace(/^(\d+)([a-z]+)$/, "$1 $2")} `;
}
