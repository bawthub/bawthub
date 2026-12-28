"use client";

import clsx from "clsx";
import { AlertTriangle } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { ColumnLabels, ReportRow, RowChevron } from "@/app/(app)/(dashboard)/tools/settings/quotas/usageParts";
import BalanceCostNotice from "@/app/chat/usage/BalanceCostNotice";
import { creditExpiry, EXPIRY_TEXT, hasExpired, nextCredit } from "@/app/providers/creditExpiry";
import { balanceAmount } from "@/app/chat/usage/providerQuota";
import type { ProviderUsage } from "@/app/chat/useUsage";
import { formatDuration } from "@/lib/dates";
import type { ProviderKey } from "./useProviders";

/** One row per API key or prepaid account: the same columns on Home, Limits and
 * under each provider in Models. A narrow sheet folds "In" under the date and
 * the last four into the breakdown. */
const COLUMNS = "grid-cols-[minmax(0,1fr)_70px_86px_12px] @max-[330px]:grid-cols-[minmax(0,1fr)_74px_72px_11px] @[31rem]:grid-cols-[minmax(0,1fr)_124px_75px_90px_14px] @[41rem]:grid-cols-[minmax(0,1fr)_80px_130px_76px_94px_14px]";
const WIDE = "hidden @[41rem]:block";
const MEDIUM = "hidden @[31rem]:block";

export const endsIn = (last4: string | null | undefined): string | null => last4 ? `•••• ${last4}` : null;

export function CreditHeader({ name = "Account" }: { name?: string }) {
  return (
    <ColumnLabels columns={COLUMNS}>
      <span>{name}</span><span className={WIDE}>Ends in</span><span>Next expiry</span><span className={MEDIUM}>In</span>
      <span className="text-right">Left</span><span />
    </ColumnLabels>
  );
}

/** A row that opens its details right below itself. */
export function Expandable({ columns, label, tone, startOpen = false, details, children }: {
  columns: string;
  label: string;
  tone?: "warning" | "error";
  startOpen?: boolean;
  details: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  const id = useId();
  return (
    <div>
      <ReportRow columns={columns} label={label} tone={tone} expanded={open} controls={id} onOpen={() => setOpen(!open)}>{children}</ReportRow>
      {open && <div id={id} className="space-y-1 border-t border-white/[0.07] bg-black/15 px-3 py-2 text-caption text-white/70 @[28rem]:px-4">{details}</div>}
    </div>
  );
}

export function RowIssue({ issue }: { issue: { text: string; tone: "warning" | "error" } }) {
  return (
    <span className={clsx("col-span-full flex items-center gap-1.5 pb-1 text-caption", issue.tone === "error" ? "text-red-300" : "text-amber-200")}>
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{issue.text}
    </span>
  );
}

export function CreditRow({ title, note, dot, last4, report, left, issue, details }: {
  title: string;
  /** Small text with the name: its provider, or its last four. */
  note?: string | null;
  /** Colour and word for a connection dot. */
  dot?: { className: string; label: string };
  last4?: string | null;
  report: ProviderUsage | null;
  /** What to say while there is no balance. */
  left: string;
  issue?: { text: string; tone: "warning" | "error" } | null;
  details: ReactNode;
}) {
  const balance = report?.balance ?? null;
  const expiry = balance && creditExpiry(nextCredit(balance));
  const tone = expiry?.tone ? EXPIRY_TEXT[expiry.tone] : "text-white/80";
  const amount = balance ? balanceAmount(balance) : null;
  const ends = endsIn(last4);
  const label = [
    title, note !== ends && note, ends && `ends in ${last4}`, amount ? `${amount} left` : left,
    expiry && expiry.date !== "No date" && `next expiry ${expiry.date}, ${expiry.span}`, report?.cached && "cached", issue?.text,
  ].filter(Boolean).join(" · ");
  return (
    <Expandable columns={COLUMNS} label={label} tone={issue?.tone} details={details}>
      <span className="min-w-0 break-words">
        {dot && <span role="img" aria-label={dot.label} className={clsx("mr-1.5 inline-block h-[7px] w-[7px] rounded-full align-[2px]", dot.className)} />}
        <span className="font-medium text-white/90">{title}</span>
        {note && <span className={clsx("block text-caption text-white/65", note === ends ? "@[41rem]:hidden" : "@[41rem]:ml-2 @[41rem]:inline")}>{note}</span>}
      </span>
      <span className={clsx(WIDE, "text-caption text-white/70")}>{ends ?? "—"}</span>
      <span className={clsx("text-caption", tone)}>
        {expiry ? expiry.date : "—"}
        {expiry && expiry.span !== "—" && <span className="block @[31rem]:hidden">{expiry.span}</span>}
      </span>
      <span className={clsx(MEDIUM, "text-caption", tone)}>{expiry?.span ?? "—"}</span>
      {amount ? <b className="whitespace-nowrap text-right font-semibold tabular-nums text-white">{amount}</b>
        : <span className="text-right text-caption text-white/65">{left}</span>}
      <RowChevron />
      {issue && <RowIssue issue={issue} />}
    </Expandable>
  );
}

export function DetailLine({ left, right }: { left: ReactNode; right?: ReactNode }) {
  return <div className="flex min-h-6 items-center justify-between gap-3"><span className="min-w-0 break-words">{left}</span>{right && <span className="shrink-0 text-right tabular-nums">{right}</span>}</div>;
}

export function readText(report: ProviderUsage | null | undefined): string | null {
  if (!report?.fetched_at) return report?.cached ? "Cached" : null;
  const age = Date.now() / 1000 - report.fetched_at;
  return `${report.cached ? "Cached" : "Read"} ${age < 5 ? "just now" : `${formatDuration(age)} ago`}`;
}

/** Whose key it is, each dated part of its credit, and how the balance is worked out. */
export function CreditBreakdown({ report, accountKey = report?.key, name, actions, children }: {
  report: ProviderUsage | null;
  accountKey?: ProviderKey | null;
  name: string;
  /** Beside how the balance is worked out, to save a line. */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const balance = report?.balance;
  const credits = (balance?.credits ?? []).filter((credit) => credit.remaining_usd > 0 || hasExpired(credit));
  return <>
    <DetailLine left={[name, endsIn(accountKey?.last4)].filter(Boolean).join(" · ")} right={readText(report)} />
    {report?.error && <p className="text-red-300">{report.error}</p>}
    {balance && credits.map((credit, index) => (
      <DetailLine key={index} left={`${creditExpiry(credit).full}${hasExpired(credit) ? " · expired" : ""}`} right={balanceAmount(balance, credit.remaining_usd)} />
    ))}
    {balance?.source === "provider_reported" && <p>Reported by the provider.</p>}
    {(balance || actions) && <div className="flex flex-wrap items-start gap-x-4">
      {balance && <div className="min-w-0 flex-1 basis-28"><BalanceCostNotice balance={balance} /></div>}
      {actions && <div className={`ml-auto ${rowActions}`}>{actions}</div>}
    </div>}
    {children}
  </>;
}

/** A row of those actions. On narrow pages it ends before the floating scroll button. */
export const rowActions = "flex flex-wrap justify-end gap-x-4 max-lg:pr-9";

/** An action in a row's details: small text with a full-size tap area. */
export const rowAction = "inline-flex min-h-9 items-center rounded-md text-caption font-medium text-cyan-300 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40 pointer-coarse:min-h-11";
