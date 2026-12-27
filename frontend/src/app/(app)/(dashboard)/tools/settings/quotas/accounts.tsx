"use client";

import clsx from "clsx";
import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import ClaudeUsageReconnect from "@/app/chat/ClaudeUsageReconnect";
import { DeviceOauthFlow, HealthLine } from "@/app/providers/ProviderConnections";
import { formatTimeUntil as formatRenewal, isClaudeAccountId, type ProviderDescriptor, type ProviderHealthEntry } from "@/app/providers/useProviders";
import { reportsOwnBalance, type ProviderUsage, type UsageLimit } from "@/app/chat/useUsage";
import { bannerQuotas, formatUsd, uncountedTurns, uncountedTurnsNote } from "@/app/chat/usage/providerQuota";
import BalanceCostNotice from "@/app/chat/usage/BalanceCostNotice";
import { useQuotaWarningAcknowledgment } from "@/app/chat/usage/quotaWarningDismissals";
import ProviderBalanceControl from "@/app/providers/ProviderBalanceControl";
import { formatDuration } from "@/lib/dates";
import { Bar, ColumnLabels, dialogAccentButton, dialogButton, Pairs, ReportRow, RowChevron, Sheet, SheetNote, type Pair } from "./usageParts";
import { Notice } from "@/lib/ui/Notice";
import { useIsAdmin } from "@/lib/useIsAdmin";

/** usage-provider id → connect-adapter id (for credential health lookup). */
export const USAGE_TO_ADAPTER: Record<string, string> = {
  claude: "claude",
  openai_chatgpt: "codex",
  anthropic_api: "anthropic-api",
  openai_api: "openai-api",
};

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
  return descriptor?.connection.connected ?? provider.available;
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
export function headlineLimit(provider: ProviderUsage): UsageLimit | null {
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
  const headline = headlineLimit(provider);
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

const SUBSCRIPTION_COLUMNS = "grid-cols-[minmax(0,1.32fr)_minmax(0,1fr)_3.5rem_1rem] @[28rem]:grid-cols-[minmax(0,1.42fr)_minmax(0,1fr)_4.5rem_1rem]";
const CREDIT_COLUMNS = "grid-cols-[minmax(0,1fr)_4.75rem_5.5rem_1rem] @[28rem]:grid-cols-[minmax(0,1fr)_7rem_7rem_1rem]";

export function AccountRow({ account, showLimitLabel = false, readOnly = false, onOpen }: { account: Account; showLimitLabel?: boolean; readOnly?: boolean; onOpen: () => void }) {
  const { provider } = account;
  const acknowledgment = useQuotaWarningAcknowledgment(provider);
  const connected = isConnected(account);
  const credit = isApiCredit(account);
  const limit = credit ? null : headlineLimit(provider);
  const balance = credit ? provider.balance : null;
  const note = balance && !acknowledgment.acknowledged ? uncountedTurnsNote(balance) : null;
  const problem = accountIssue(account, !readOnly);
  // A caveat about the estimate, not a problem: worded, but the row is not tinted.
  const issue = problem ?? (note ? { tone: "warning" as const, text: `${note} · Real credit may be lower` } : null);
  const left = balance ? `${uncountedTurns(balance) > 0 ? "≈ " : ""}${formatUsd(balance.remaining_usd)}` : null;
  const missing = !connected ? "Not connected"
    : provider.status === "not_implemented" ? "Not tracked"
      : credit ? provider.balance_supported && !provider.error ? "Not set" : "Unavailable"
        : provider.status === "ok" ? "No limits reported" : "Unknown";
  const source = !balance ? null : balance.source === "provider_reported" ? "Reported" : "Estimated";
  const reset = limit?.resets_at ? formatTimeUntil(limit.resets_at) : null;
  const label = [
    provider.display_name,
    limit ? `${limit.label}: ${Math.round(limit.used_pct!)}% used` : left ? `${left} left` : missing,
    reset && `resets in ${reset}`, source, provider.cached && "cached", issue?.text,
  ].filter(Boolean).join(" · ");

  return (
    <ReportRow columns={credit ? CREDIT_COLUMNS : SUBSCRIPTION_COLUMNS} label={label} onOpen={onOpen} tone={problem?.tone}>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 py-1 font-medium leading-tight">
        <span className="min-w-0 break-words">{provider.display_name}</span>
        {provider.cached && <span className="text-caption font-normal text-amber-200">Cached</span>}
        {showLimitLabel && limit && <span className="w-full text-caption font-normal text-white/65">{limit.label}</span>}
      </span>
      {limit ? <>
        <span className="grid grid-cols-[minmax(0,1fr)_2.5rem] items-center gap-1.5">
          <Bar value={limit.used_pct!} max={100} fill={limitFill(limit)} />
          <b className="text-right font-semibold tabular-nums text-white">{Math.round(limit.used_pct!)}%</b>
        </span>
        <span className="text-right text-caption tabular-nums text-white/65">{reset ?? "—"}</span>
      </> : left ? <>
        <span className="text-right text-caption text-white/65">{source}</span>
        <b aria-label="API credit left" className="whitespace-nowrap text-right font-semibold tabular-nums text-white">{left}</b>
      </> : <span className="col-span-2 text-right text-caption text-white/65">{missing}</span>}
      <RowChevron />
      {issue && (
        <span className={clsx("col-span-full flex items-center gap-1.5 pb-2 text-caption", issue.tone === "error" ? "text-red-300" : "text-amber-200")}>
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{issue.text}
        </span>
      )}
    </ReportRow>
  );
}

/** Subscriptions beside API credit; one row per account. */
export function AccountLists({ accounts, readOnly = false, onOpen }: {
  accounts: Account[];
  /** For someone who can't reconnect an account. */
  readOnly?: boolean;
  onOpen: (provider: string) => void;
}) {
  const credit = accounts.filter(isApiCredit);
  const subscriptions = accounts.filter((account) => !isApiCredit(account));
  // One shared window is named once in the header; mixed windows are named per row.
  const windows = new Set(subscriptions.map(({ provider }) => headlineLimit(provider)?.label).filter(Boolean));
  const shared = windows.size === 1 ? [...windows][0] : null;
  const row = (account: Account) => (
    <AccountRow key={account.provider.provider} account={account} showLimitLabel={!shared} readOnly={readOnly} onOpen={() => onOpen(account.provider.provider)} />
  );
  return (
    <div className="grid items-start gap-3 @[58rem]:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)] @[58rem]:gap-4">
      <Sheet title="Subscriptions" label="Subscriptions" aside={shared}>
        {subscriptions.length ? <>
          <ColumnLabels columns={SUBSCRIPTION_COLUMNS}><span>Account</span><span>Used</span><span className="text-right">Resets in</span><span /></ColumnLabels>
          {subscriptions.map(row)}
        </> : <SheetNote>No subscriptions to show.</SheetNote>}
      </Sheet>
      <Sheet title="API credit" label="API credit" aside="USD">
        {credit.length ? <>
          <ColumnLabels columns={CREDIT_COLUMNS}><span>Account</span><span className="text-right">Source</span><span className="text-right">Left</span><span /></ColumnLabels>
          {credit.map(row)}
        </> : <SheetNote>No API accounts to show.</SheetNote>}
      </Sheet>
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
export function AccountDetails({ account, onReconnected, onBalanceSaved, onVisibility, hidden = false, updating, editBalance = false }: {
  account: Account;
  onReconnected?: () => void;
  onBalanceSaved: () => void | Promise<void>;
  /** Hide from, or show again in, the usage screens. */
  onVisibility: () => void;
  hidden?: boolean;
  updating: boolean;
  /** Open with the balance form showing (the chat links here to set one). */
  editBalance?: boolean;
}) {
  const { provider, health, descriptor } = account;
  const isAdmin = useIsAdmin();
  const acknowledgment = useQuotaWarningAcknowledgment(provider);
  const [deviceFlow, setDeviceFlow] = useState(false);
  const [editing, setEditing] = useState(editBalance);
  const connected = isConnected(account);
  const credit = isApiCredit(account);
  const { balance, spend } = provider;
  const claudeReconnect = isClaudeAccountId(provider.provider) &&
    (needsReconnect(health) || provider.status === "stale" || provider.status === "unauthorized");
  // Always offered: health can read "ok" while upstream still rejects the
  // credential, and the chat credential card needs a reachable reconnect.
  const deviceReconnect = !claudeReconnect && !!descriptor?.auth_methods.includes("device_oauth");
  // Provider-reported credit has a refresh button here, not a form; an account
  // with no balance yet has nothing else to show, so its form is already open.
  const manual = !!balance && balance.source !== "provider_reported" && provider.manual_balance_supported !== false;
  // Anyone may refresh reported credit; the form would only repeat the admin note below.
  const showBalanceControl = credit && connected && (!manual || editing) && (isAdmin || reportsOwnBalance(provider));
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
          ["API credit left", `${uncountedTurns(balance) > 0 ? "≈ " : ""}${formatUsd(balance.remaining_usd)}`],
        ]} />
        {balance.source === "provider_reported" && (balance.amount_usd == null || balance.used_usd == null) && (
          <p>{balance.amount_usd == null
            ? "Reported by the provider. Original deposit and account-wide charges are unknown."
            : "Reported by the provider. Account-wide charges are not reported."}</p>
        )}
        <BalanceCostNotice balance={balance} acknowledgment={acknowledgment} />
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

      {showBalanceControl && <ProviderBalanceControl provider={provider} anchorId={`balance-${provider.provider}`} onSaved={onBalanceSaved} focusOnMount={editing} />}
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
          {hidden ? "Show in Usage" : "Hide from Usage"}
        </button>
        {deviceReconnect && !deviceFlow && <button type="button" onClick={() => setDeviceFlow(true)} className={dialogAccentButton}>Reconnect</button>}
        {credit && connected && manual && !editing && <button type="button" onClick={() => setEditing(true)} className={dialogAccentButton}>Enter balance</button>}
      </div>}
    </>
  );
}
