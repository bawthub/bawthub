"use client";

import { useEffect, useRef, useState } from "react";
import ClaudeUsageReconnect from "@/app/chat/ClaudeUsageReconnect";
import { DeviceOauthFlow, HealthLine } from "@/app/providers/ProviderConnections";
import { formatTimeUntil as formatRenewal, isClaudeAccountId, type ProviderDescriptor, type ProviderHealthEntry } from "@/app/providers/useProviders";
import { canSetManualBalance, reportName, reportsOwnBalance, type ProviderUsage, type UsageLimit } from "@/app/chat/useUsage";
import { balanceAmount, bannerQuotas, formatUsd } from "@/app/chat/usage/providerQuota";
import BalanceCostNotice from "@/app/chat/usage/BalanceCostNotice";
import ProviderBalanceControl, { ProviderKeyForm } from "@/app/providers/ProviderBalanceControl";
import { CreditBreakdown, CreditHeader, CreditRow, DetailLine, Expandable, readText, rowAction, RowIssue } from "@/app/providers/creditRows";
import { formatDuration } from "@/lib/dates";
import { isUsageProblem, quotaLimitLabel, shownLimits } from "../../_components/quotaCards";
import { Bar, ColumnLabels, DetailDialog, dialogAccentButton, dialogButton, Pairs, RowChevron, Sheet, type Pair } from "./usageParts";
import { Notice } from "@/lib/ui/Notice";
import { useIsAdmin } from "@/lib/useIsAdmin";

/** The provider account a usage report belongs to: its API key's, or the login's. */
export const accountId = (report: ProviderUsage): string =>
  report.key?.id ?? (report.provider === "openai_chatgpt" ? "codex" : report.provider);

export interface Account {
  provider: ProviderUsage;
  health?: ProviderHealthEntry;
  descriptor?: ProviderDescriptor;
}

/** Countdown to a reset, e.g. "2h 5m"; "now" once it has passed. */
function formatTimeUntil(unixSeconds: number): string {
  const diff = unixSeconds - Date.now() / 1000;
  return diff <= 0 ? "now" : formatDuration(diff);
}

function formatTimeAgo(unixSeconds: number): string {
  const diff = Date.now() / 1000 - unixSeconds;
  return diff < 5 ? "just now" : `${formatDuration(diff)} ago`;
}

function limitFill(limit: UsageLimit): string {
  const pct = limit.used_pct ?? 0;
  if (limit.severity === "critical" || pct >= 80) return "bg-red-500";
  return pct >= 50 ? "bg-amber-500" : "bg-emerald-500";
}

export function isConnected({ provider, descriptor }: Account): boolean {
  return descriptor?.connection.connected ?? (provider.available || isUsageProblem(provider.status));
}

/** Prepaid API credit rather than a subscription window. Old services may
 * still label a connected API-key account as windows: show its balance
 * control, not a misleading quota. */
export function isApiCredit(account: Account): boolean {
  const { provider, descriptor } = account;
  return provider.kind === "balance" || provider.kind === "spend" ||
    (isConnected(account) && !!descriptor?.auth_methods.includes("api_key") && descriptor.category !== "search");
}

/** The limit closest to stopping work, from the windows the chat banner uses. */
function headlineLimit(provider: ProviderUsage): UsageLimit | null {
  return bannerQuotas({ ...provider, available: true })
    .reduce<UsageLimit | null>((best, limit) => !best || limit.used_pct! > best.used_pct! ? limit : best, null);
}

const STATUS_TEXT: Record<string, { text: string; tone: "warning" | "error" }> = {
  stale: { text: "Sign-in expired", tone: "warning" },
  usage_stale: { text: "Could not check for new usage", tone: "warning" },
  unauthorized: { text: "Sign-in failed", tone: "error" },
  rate_limited: { text: "Provider is limiting usage checks", tone: "warning" },
  error: { text: "Could not check usage", tone: "error" },
};

/** A non-critical provider check raises no reconnect warning (TASK-2104). */
const needsReconnect = (health?: ProviderHealthEntry) =>
  (health?.state === "broken" || health?.state === "warning") && health.critical !== false;

/** What is wrong with an account, in one line for its row; null when healthy. */
export function accountIssue(account: Account, canReconnect = true): { text: string; tone: "warning" | "error" } | null {
  if (!isConnected(account)) return null;
  const { provider, health } = account;
  const headline = isApiCredit(account) ? null : headlineLimit(provider);
  const hasValue = headline != null || provider.balance != null;
  const status = STATUS_TEXT[provider.status];
  if (status) return { tone: status.tone, text: hasValue ? `${status.text} · Last known value` : status.text };
  const next = canReconnect ? " · Open to reconnect" : "";
  if (needsReconnect(health)) return health!.state === "broken"
    ? { tone: "error", text: `Sign-in needs attention${next}` }
    : { tone: "warning", text: `Sign-in expiring${next}` };
  const other = provider.limits.find((limit) => limit !== headline && (limit.used_pct ?? 0) >= 80);
  return other ? { tone: "warning", text: `${other.label}: ${Math.round(other.used_pct!)}% used` } : null;
}

const SUBSCRIPTION_COLUMNS = "grid-cols-[minmax(0,1.6fr)_minmax(76px,1fr)_56px_12px] @[31rem]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_90px_14px]";

/** What an account's row says while it has no value to show. */
export function missingValue(account: Account): string {
  const { provider } = account;
  return !isConnected(account) ? "Not connected"
    : provider.status === "not_implemented" ? "Not tracked"
      : isApiCredit(account) ? provider.balance_supported && !provider.error && provider.manual_balance_supported !== false ? "Not set" : "Unavailable"
        : provider.status === "ok" ? "No limits reported" : "Unknown";
}

function limitValue(limit: UsageLimit): string {
  if (limit.id !== "credit_balance" || limit.limit == null) return `${Math.round(limit.used_pct ?? 0)}%`;
  return limit.unit === "USD" ? formatUsd(limit.limit) : `${limit.limit.toFixed(2)} ${limit.unit ?? ""}`.trim();
}

const resetText = (limit: UsageLimit) => limit.resets_at ? formatTimeUntil(limit.resets_at) : null;

/** One row per limit of a subscription; each opens its exact reset below it. */
function SubscriptionRows({ account, readOnly, onReconnected, onDetails }: AccountRowsProps) {
  const { provider, health } = account;
  const issue = accountIssue(account, !readOnly);
  const signInBroken = isClaudeAccountId(provider.provider) &&
    (needsReconnect(health) || provider.status === "stale" || provider.status === "unauthorized");
  const limits = isConnected(account) ? shownLimits(provider) : [];
  const actions = onDetails && <button type="button" className={rowAction} onClick={() => onDetails(provider.provider)}>Account details</button>;
  const problem = <>
    {provider.error && <p className="text-red-300">{provider.error}</p>}
    {signInBroken && !readOnly && <ClaudeUsageReconnect providerId={provider.provider} onReconnected={onReconnected} />}
  </>;
  if (!limits.length) {
    const missing = missingValue(account);
    return (
      <Expandable columns={SUBSCRIPTION_COLUMNS} label={[provider.display_name, missing, issue?.text].filter(Boolean).join(" · ")} tone={issue?.tone}
        startOpen={signInBroken && !readOnly} details={<><DetailLine left={missing} right={readText(provider)} />{problem}{actions}</>}>
        <span className="min-w-0 break-words font-medium text-white/90">{provider.display_name}</span>
        <span className="col-span-2 text-right text-caption text-white/65">{missing}</span>
        <RowChevron />
        {issue && <RowIssue issue={issue} />}
      </Expandable>
    );
  }
  return limits.map((limit, index) => {
    const credit = limit.id === "credit_balance";
    const name = quotaLimitLabel(limit), value = limitValue(limit), reset = resetText(limit);
    const rowIssue = index === 0 ? issue : null;
    const at = limit.resets_at ? new Date(limit.resets_at * 1000).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null;
    return (
      <Expandable key={limit.id} columns={SUBSCRIPTION_COLUMNS} tone={rowIssue?.tone} startOpen={index === 0 && signInBroken && !readOnly}
        label={[provider.display_name, `${name}: ${value}${credit ? "" : " used"}`, reset && `resets in ${reset}`, provider.cached && "cached", rowIssue?.text].filter(Boolean).join(" · ")}
        details={<>
          <DetailLine left={at ? `Resets ${at}` : "No reset time reported"} right={readText(provider)} />
          {index === 0 && problem}
          {actions}
        </>}>
        <span className="min-w-0 break-words">
          <span className="font-medium text-white/90">{provider.display_name}</span>
          <span className="block text-caption text-white/65">{name}</span>
        </span>
        {credit ? <span className="col-span-2 text-right font-semibold tabular-nums text-white">{value}</span> : <>
          <span className="grid grid-cols-[minmax(0,1fr)_2.25rem] items-center gap-1.5">
            <Bar value={limit.used_pct ?? 0} max={100} fill={limitFill(limit)} />
            <span className="text-right text-caption tabular-nums text-white/90">{value}</span>
          </span>
          <span className="text-right text-caption tabular-nums text-white/80">{reset ?? "—"}</span>
        </>}
        <RowChevron />
        {rowIssue && <RowIssue issue={rowIssue} />}
      </Expandable>
    );
  });
}

interface AccountRowsProps {
  account: Account;
  /** For someone who can't change or reconnect an account. */
  readOnly: boolean;
  onReconnected?: () => void;
  /** Opens everything about the account (Limits page). */
  onDetails?: (provider: string) => void;
}

function CreditAccountRow({ account, several, readOnly, onDetails, onEditBalance }: AccountRowsProps & {
  /** Its provider has other keys too, so the row is named after the key. */
  several: boolean;
  onEditBalance: (provider: string) => void;
}) {
  const { provider } = account;
  const { key } = provider;
  const named = !!key && (several || reportName(provider) !== provider.display_name);
  const editable = !readOnly && canEditBalance(account);
  const verb = provider.balance || provider.error ? "Update balance" : "Set balance";
  return (
    <CreditRow title={named ? key!.name : provider.display_name} note={named ? provider.display_name : null} last4={key?.last4}
      report={provider} left={missingValue(account)} issue={accountIssue(account, !readOnly)}
      details={<CreditBreakdown report={provider} name={provider.display_name} actions={(editable || onDetails) && <>
          {onDetails && <button type="button" className={rowAction} onClick={() => onDetails(provider.provider)}>Account details</button>}
          {editable && <button type="button" className={rowAction} aria-haspopup="dialog" aria-label={`${verb} for ${reportName(provider)}`}
            onClick={() => onEditBalance(provider.provider)}>{verb}</button>}
        </>} />} />
  );
}

/** Someone types this balance in; the provider doesn't report it. */
export const canEditBalance = (account: Account) =>
  isConnected(account) && canSetManualBalance(account.provider) && !reportsOwnBalance(account.provider);

/** API credit beside subscriptions: one row per key and per limit, on Home and the Limits page. */
export function AccountLists({ accounts, readOnly = false, onReconnected, onRenamed, onDetails, linked, onLinkedClosed }: {
  accounts: Account[];
  readOnly?: boolean;
  onReconnected?: () => void;
  /** A key got another name: read the reports that carry it again. */
  onRenamed: () => void | Promise<void>;
  onDetails?: (provider: string) => void;
  /** The account a link asks to set the balance of (the chat links to one). */
  linked?: string | null;
  onLinkedClosed?: () => void;
}) {
  // Which opening of the form is on screen, so a slow save from one that was
  // closed can't close the next.
  const [editing, setEditing] = useState<{ provider: string; opening: number } | null>(null);
  const openings = useRef(0);
  const shown = editing ?? (linked ? { provider: linked, opening: 0 } : null);
  const editAccount = shown && !readOnly ? accounts.find((account) => account.provider.provider === shown.provider && canEditBalance(account)) : undefined;
  const close = () => { setEditing(null); onLinkedClosed?.(); };
  const current = useRef(shown?.opening);
  useEffect(() => { current.current = shown?.opening; });

  const credit = accounts.filter(isApiCredit);
  const subscriptions = accounts.filter((account) => !isApiCredit(account));
  const several = (account: Account) => !!account.provider.key && credit.some((other) =>
    other !== account && other.provider.key?.provider === account.provider.key!.provider);
  return (
    <div className="grid items-start gap-3 @[58rem]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
      {credit.length > 0 && <Sheet title="API credit" label="API credit" aside="USD">
        <CreditHeader />
        {credit.map((account) => <CreditAccountRow key={account.provider.provider} account={account} several={several(account)} readOnly={readOnly} onDetails={onDetails}
          onEditBalance={(provider) => setEditing({ provider, opening: ++openings.current })} />)}
      </Sheet>}
      {subscriptions.length > 0 && <Sheet title="Subscriptions" label="Subscriptions">
        <ColumnLabels columns={SUBSCRIPTION_COLUMNS}><span>Account</span><span>Used</span><span className="text-right">Resets in</span><span /></ColumnLabels>
        {subscriptions.map((account) => <SubscriptionRows key={account.provider.provider} account={account} readOnly={readOnly} onReconnected={onReconnected} onDetails={onDetails} />)}
      </Sheet>}
      {shown && editAccount && (
        <DetailDialog key={shown.opening} title={reportName(editAccount.provider)} onClose={close}>
          <ProviderKeyForm provider={editAccount.provider} focusOnMount onCancel={close}
            onSaved={async ({ renamed }) => {
              if (renamed) await onRenamed();
              if (current.current === shown.opening) close();
            }} />
        </DetailDialog>
      )}
    </div>
  );
}

function limitPairs(limit: UsageLimit): Pair[] {
  const inactive = limit.active === false ? " · inactive" : "";
  const window = limit.window && !limit.label.toLowerCase().startsWith("weekly") ? ` (${limit.window})` : "";
  const used = limit.used_pct == null ? "Unknown" : `${Math.round(limit.used_pct)}% used`;
  return [[`${limit.label}${window}`, `${used}${limit.resets_at ? ` · resets in ${formatTimeUntil(limit.resets_at)}` : ""}${inactive}`]];
}

/** Everything about one account: limits or balance math, sign-in, and actions. */
export function AccountDetails({ account, onReconnected, onBalanceRefresh, onVisibility, hidden = false, updating }: {
  account: Account;
  onReconnected?: () => void;
  /** Read the credit a provider reports itself again. */
  onBalanceRefresh: () => void | Promise<void>;
  /** Hide from, or show again in, the usage screens. */
  onVisibility: () => void;
  hidden?: boolean;
  updating: boolean;
}) {
  const { provider, health, descriptor } = account;
  const isAdmin = useIsAdmin();
  const [deviceFlow, setDeviceFlow] = useState(false);
  const connected = isConnected(account);
  const credit = isApiCredit(account);
  const { balance, spend } = provider;
  const claudeReconnect = isClaudeAccountId(provider.provider) &&
    (needsReconnect(health) || provider.status === "stale" || provider.status === "unauthorized");
  // Always offered: health can read "ok" while upstream still rejects the
  // credential, and the chat credential card needs a reachable reconnect.
  const deviceReconnect = !claudeReconnect && !!descriptor?.auth_methods.includes("device_oauth");
  const quiet = descriptor?.connection.auth_method === "api_key";
  const renews = health?.state === "ok" && !quiet ? formatRenewal(health.expires_at) : null;
  const renewed = health?.state === "ok" && !quiet && health.last_refresh_at
    ? new Date(health.last_refresh_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null;
  const signIn: Pair[] = [
    ...(renews ? [["Token renews in", renews] as Pair] : []),
    ...(renews || renewed ? [["Automatic renewal", renewed ? `OK · last ${renewed}` : "OK"] as Pair] : []),
  ];
  const status = STATUS_TEXT[provider.status];

  return (
    <>
      {(provider.error || status) && (
        <Notice tone={status?.tone === "warning" ? "warning" : "error"} live={false}>{status?.text}{status && provider.error ? ": " : ""}{provider.error ?? (provider.status === "unauthorized" ? ". The sign-in was refused or the API key is missing." : ".")}</Notice>
      )}
      {!connected && <p>This account is not connected.</p>}
      {health && health.state !== "ok" && <HealthLine health={health} authMethod={descriptor?.connection.auth_method} />}

      {!credit && (provider.limits.length > 0 || signIn.length > 0) && <Pairs rows={[...provider.limits.flatMap(limitPairs), ...signIn]} />}
      {!credit && provider.limits.length === 0 && !provider.error && (
        provider.status === "not_implemented" ? <p>Usage tracking is not available for this provider.</p>
          : provider.status === "ok" && <p>No usage limits reported.</p>
      )}

      {credit && (balance ? <>
        <Pairs rows={balance.source === "provider_reported" ? [
          ...(balance.amount_usd == null ? [] : [["Total credit", formatUsd(balance.amount_usd)] as Pair]),
          ...(balance.used_usd == null ? [] : [["Used", formatUsd(balance.used_usd)] as Pair]),
          ["API credit left", formatUsd(balance.remaining_usd)],
        ] : [
          ["Balance entered", `${formatUsd(balance.amount_usd ?? 0)}${balance.as_of ? ` · ${new Date(balance.as_of * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : ""}`],
          ["Estimated API use since", formatUsd(balance.used_usd ?? 0)],
          ["API credit left", balanceAmount(balance)],
        ]} />
        {balance.source === "provider_reported" && (balance.amount_usd == null || balance.used_usd == null) && (
          <p>{balance.amount_usd == null
            ? "Reported by the provider. Original deposit and account-wide charges are unknown."
            : "Reported by the provider. Account-wide charges are not reported."}</p>
        )}
        <BalanceCostNotice balance={balance} />
      </> : <p>{provider.error || provider.manual_balance_supported === false ? "Balance unavailable." : provider.balance_supported ? "No balance set yet." : "API balance needs the llm-bawt update."}</p>)}
      {credit && provider.balance_supported && spend && <div>
        <Pairs title={spend.source === "anthropic_reported" ? "Organization spend" : "Estimated spend in this app"} rows={[
          ["Today", formatUsd(spend.today_usd)],
          ["Last 7 days", formatUsd(spend.seven_day_usd)],
          ["This month", formatUsd(spend.month_usd)],
        ]} />
        <p className="mt-2 text-caption">{spend.source === "anthropic_reported"
          ? "Reported by the provider in daily buckets, separate from the balance."
          : "Spend covers the whole period, separate from the balance."}</p>
      </div>}
      {credit && signIn.length > 0 && <Pairs title="Sign-in" rows={signIn} />}

      {credit && connected && reportsOwnBalance(provider) && <ProviderBalanceControl provider={provider} onSaved={onBalanceRefresh} />}
      {isAdmin && claudeReconnect && <ClaudeUsageReconnect providerId={provider.provider} onReconnected={onReconnected} />}
      {deviceReconnect && deviceFlow && descriptor && (
        <DeviceOauthFlow providerId={descriptor.id}
          onDone={() => {
            // Let "Connected." show for 2s, then return to the actions.
            onReconnected?.();
            setTimeout(() => setDeviceFlow(false), 2000);
          }}
          onCancel={() => setDeviceFlow(false)} />
      )}

      <p className="text-caption text-white/65">
        {[provider.backend, provider.cached && "Cached", provider.fetched_at && `Fetched ${formatTimeAgo(provider.fetched_at)}`].filter(Boolean).join(" · ")}
      </p>
      {!isAdmin ? <p className="text-body text-white/60">
        {claudeReconnect || needsReconnect(health) || provider.status === "unauthorized" || provider.status === "stale" ? "Only an admin can reconnect this account." : "Only an admin can change this account."}
      </p> : <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onVisibility} disabled={updating} className={dialogButton}
          title={hidden ? undefined : "Hides this account from usage screens; its models stay available"}>
          {hidden ? "Show in Limits" : "Hide from Limits"}
        </button>
        {deviceReconnect && !deviceFlow && <button type="button" onClick={() => setDeviceFlow(true)} className={dialogAccentButton}>Reconnect</button>}
      </div>}
    </>
  );
}
