import { viewerTimeZone } from "@/lib/viewerTimeZone";
import type { UsageBalance, UsageCredit } from "@/app/chat/useUsage";

const DAY_MS = 86_400_000;
/** Less than this left isn't worth hurrying to spend, so its date stays plain. */
const WORTH_WARNING_USD = 10;

export interface CreditExpiry {
  /** "Jan 21"; "No date" when it never ends. */
  date: string;
  /** "26 days", "1 day", "Expired", or "—". */
  span: string;
  /** "Jan 21, 8:45 PM" in the viewer's own time; empty when it never ends. */
  at: string;
  /** "Jan 21, 2027 · 8:45 PM EST" in the viewer's own time. */
  full: string;
  /** Yellow from 7 days out, red from one, only while more than $10 of it is left. */
  tone: "soon" | "now" | null;
}

export const EXPIRY_TEXT = { soon: "text-[#fde047]", now: "text-[#ff9898]" } as const;

export const hasExpired = (credit: UsageCredit, now = Date.now()): boolean =>
  credit.expires_at != null && credit.expires_at * 1000 <= now;

/** The credit whose date matters next. One that has run out counts only when nothing else is left to show. */
export function nextCredit(balance: UsageBalance | null | undefined, now = Date.now()): UsageCredit | null {
  const credits = balance?.credits ?? [];
  const live = credits.filter((credit) => !hasExpired(credit, now) && credit.remaining_usd > 0);
  const dated = live.filter((credit) => credit.expires_at != null);
  if (dated.length) return dated.reduce((next, credit) => credit.expires_at! < next.expires_at! ? credit : next);
  if (live.length) return null;
  return credits.reduce<UsageCredit | null>((last, credit) =>
    hasExpired(credit, now) && (!last || credit.expires_at! > last.expires_at!) ? credit : last, null);
}

export function creditExpiry(credit: UsageCredit | null | undefined, now = Date.now(), timeZone = viewerTimeZone()): CreditExpiry {
  if (credit?.expires_at == null) return { date: "No date", span: "—", at: "", full: "No expiry set", tone: null };
  const at = new Date(credit.expires_at * 1000);
  const days = Math.ceil((at.getTime() - now) / DAY_MS);
  const part = (options: Intl.DateTimeFormatOptions) => at.toLocaleString("en-US", { timeZone, ...options });
  const day = part({ month: "short", day: "numeric" });
  const year = part({ year: "numeric" });
  const warns = days > 0 && days <= 7 && credit.remaining_usd > WORTH_WARNING_USD;
  return {
    date: day,
    span: days <= 0 ? "Expired" : days === 1 ? "1 day" : `${days} days`,
    at: `${day}, ${part({ hour: "numeric", minute: "2-digit" })}`,
    full: `${day}, ${year} · ${part({ hour: "numeric", minute: "2-digit", timeZoneName: "short" })}`,
    tone: !warns ? null : days <= 1 ? "now" : "soon",
  };
}
