// TASK-4556: the two kinds of dollar amount, told apart by color with one legend per screen.
import type { PricedKind, Spend } from "@/lib/usageSpend";
import { retroMoney } from "./RetroView";

export const PRICED_KINDS: PricedKind[] = ["api", "subscription"];
export const PRICE_COLOR: Record<PricedKind, string> = { api: "#67e8f9", subscription: "#fcd34d" };
const LEGEND: Record<PricedKind, string> = {
  api: "API charges",
  subscription: "Estimated API prices, not actual cost through subscription",
};
/** What a screen reader hears instead of the color. */
export const SPOKEN: Record<PricedKind, string> = { api: "API charge", subscription: "Subscription estimate" };

export function PriceLegend({ className = "" }: { className?: string }) {
  return <ul aria-label="What the price colors mean"
    className={`flex flex-col gap-x-5 gap-y-1 text-label @min-[640px]:flex-row ${className}`}>
    {PRICED_KINDS.map((kind) => <li key={kind} className="flex items-baseline gap-[7px]" style={{ color: PRICE_COLOR[kind] }}>
      <i aria-hidden className={`h-[9px] w-[9px] shrink-0 ${kind === "api" ? "rounded-[2px]" : "rounded-full"}`}
        style={{ background: "currentColor" }} />{LEGEND[kind]}
    </li>)}
  </ul>;
}

/** One amount in its color. A missing amount is a dash, never $0. */
export function Price({ kind, value }: { kind: PricedKind; value: number | null }) {
  if (value === null) return <span className="font-normal text-[#8192aa]"><span aria-hidden>—</span>
    <span className="sr-only">{`${SPOKEN[kind]}: none`}</span></span>;
  return <span className="whitespace-nowrap" style={{ color: PRICE_COLOR[kind] }}>
    <span className="sr-only">{`${SPOKEN[kind]}: `}</span>{retroMoney(value)}
  </span>;
}

/** The amounts a total has, API first, one under the other; `missing` when it has neither. */
export function Prices({ spend, missing = "—" }: { spend: Spend; missing?: string }) {
  const kinds = PRICED_KINDS.filter((kind) => spend[kind] !== null);
  if (!kinds.length) return <>{missing}</>;
  return <>{kinds.map((kind) => <span key={kind} className="block"><Price kind={kind} value={spend[kind]} /></span>)}</>;
}
