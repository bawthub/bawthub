"use client";

import { useState } from "react";
import ClaudeUsageReconnect from "@/app/chat/ClaudeUsageReconnect";
import { DeviceOauthFlow, HealthLine } from "@/app/providers/ProviderConnections";
import { providerDisplayName } from "@/app/models/modelProviders";
import { formatTimeUntil as formatRenewal, isClaudeAccountId, vendorForAccount, type ProviderDescriptor, type ProviderHealthEntry } from "@/app/providers/useProviders";
import { balanceWithheld, canSetManualBalance, reportsOwnBalance, type ProviderUsage, type UsageLimit } from "@/app/chat/useUsage";
import { formatUsd } from "@/app/chat/usage/providerQuota";
import BalanceCostNotice from "@/app/chat/usage/BalanceCostNotice";
import ProviderBalanceControl from "@/app/providers/ProviderBalanceControl";
import { formatDuration } from "@/lib/dates";
import { isUsageProblem } from "../../_components/quotaCards";
import { dialogAccentButton, dialogButton, Pairs, type Pair } from "./usageParts";
import { ADMIN_ONLY_SHORT, useIsAdmin } from "@/lib/useIsAdmin";

/** The provider account a usage report belongs to: its API key's, or the login's. */
export const accountId = (report: ProviderUsage): string =>
  report.key?.id ?? (report.provider === "openai_chatgpt" ? "codex" : report.provider);

export interface Account {
  provider: ProviderUsage;
  health?: ProviderHealthEntry;
  descriptor?: ProviderDescriptor;
}

/** "5m ago", or "just now". */
export function timeAgo(unixSeconds: number, now = Date.now()): string {
  const diff = now / 1000 - unixSeconds;
  return diff < 60 ? "just now" : `${formatDuration(diff)} ago`;
}

export const isLimitCritical = (limit: UsageLimit) => limit.severity === "critical" || (limit.used_pct ?? 0) >= 80;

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

export interface AccountGroup {
  /** Null when nothing needs telling apart. */
  label: string | null;
  subscriptions: Account[];
  keys: Account[];
}

/**
 * Accounts by the company behind them, each company's subscriptions before its
 * API keys. One with only a single key joins "Other providers", which comes last.
 */
export function accountGroups(accounts: Account[]): AccountGroup[] {
  const companies = new Map<string, Account[]>(), other: Account[] = [];
  for (const account of accounts) {
    const vendor = vendorForAccount(accountId(account.provider));
    if (vendor) companies.set(vendor, [...(companies.get(vendor) ?? []), account]);
    else other.push(account);
  }
  const group = (label: string | null, of: Account[]): AccountGroup =>
    ({ label, subscriptions: of.filter((account) => !isApiCredit(account)), keys: of.filter(isApiCredit) });
  const groups: AccountGroup[] = [];
  for (const [vendor, of] of companies) {
    if (of.length > 1 || !isApiCredit(of[0])) groups.push(group(providerDisplayName(vendor), of));
    else other.push(of[0]);
  }
  groups.sort((a, b) => a.label!.localeCompare(b.label!));
  if (other.length) {
    other.sort((a, b) => accounts.indexOf(a) - accounts.indexOf(b));
    groups.push(group(groups.length ? "Other providers" : null, other));
  }
  return groups;
}

const STATUS_TEXT: Record<string, { text: string; tone: "warning" | "error" }> = {
  stale: { text: "Sign-in expired.", tone: "warning" },
  usage_stale: { text: "Could not check for new usage.", tone: "warning" },
  unauthorized: { text: "Sign-in failed.", tone: "error" },
  rate_limited: { text: "Provider is limiting usage checks.", tone: "warning" },
  error: { text: "Could not check usage.", tone: "error" },
};

/** A non-critical provider check raises no reconnect warning (TASK-2104). */
const needsReconnect = (health?: ProviderHealthEntry) =>
  (health?.state === "broken" || health?.state === "warning") && health.critical !== false;

/** Whether signing in again is what this account needs. */
export const signInFailed = ({ provider, health }: Account) =>
  needsReconnect(health) || provider.status === "stale" || provider.status === "unauthorized";

/** What is wrong with an account, in a sentence or two for its tile; null when healthy. */
export function accountProblem(account: Account, now = Date.now()): { text: string; tone: "warning" | "error" } | null {
  if (!isConnected(account)) return null;
  const { provider, health } = account;
  const status = STATUS_TEXT[provider.status];
  if (status) {
    const old = provider.fetched_at && (provider.balance || provider.limits.length)
      ? ` Last ${provider.balance ? "value" : "values"} from ${timeAgo(provider.fetched_at, now)}.` : "";
    return { tone: status.tone, text: status.text + old };
  }
  if (!needsReconnect(health)) return null;
  return health!.state === "broken" ? { tone: "error", text: "Sign-in needs attention." } : { tone: "warning", text: "Sign-in is expiring." };
}

/** What an account's tile says while it has no value to show. */
export function missingValue(account: Account, readOnly = false): string {
  const { provider } = account;
  return !isConnected(account) ? "Not connected"
    : provider.status === "not_implemented" ? "Not tracked"
      : isApiCredit(account) ? balanceWithheld(provider, !readOnly) ? ADMIN_ONLY_SHORT : provider.balance_supported && !provider.error && provider.manual_balance_supported !== false ? "No balance set" : "Balance unavailable"
        : provider.status === "ok" ? "No limits reported" : "Usage unknown";
}

export function limitValue(limit: UsageLimit): string {
  if (limit.id !== "credit_balance" || limit.limit == null) return `${Math.round(limit.used_pct ?? 0)}%`;
  return limit.unit === "USD" ? formatUsd(limit.limit) : `${limit.limit.toFixed(2)} ${limit.unit ?? ""}`.trim();
}

/** Someone types this balance in; the provider doesn't report it. */
export const canEditBalance = (account: Account) =>
  isConnected(account) && canSetManualBalance(account.provider) && !reportsOwnBalance(account.provider);

/** What an account's tile leaves out: how its balance is worked out, longer spend, sign-in, and hiding it. */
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
  const claudeReconnect = isClaudeAccountId(provider.provider) && signInFailed(account);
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

  return (
    <>
      {!connected && <p>This account is not connected.</p>}
      {health && health.state !== "ok" && <HealthLine health={health} authMethod={descriptor?.connection.auth_method} />}

      {credit && balance && <>
        <Pairs rows={balance.source === "provider_reported" ? [
          ...(balance.amount_usd == null ? [] : [["Total credit", formatUsd(balance.amount_usd)] as Pair]),
          ...(balance.used_usd == null ? [] : [["Used", formatUsd(balance.used_usd)] as Pair]),
        ] : [
          ["Balance entered", `${formatUsd(balance.amount_usd ?? 0)}${balance.as_of ? ` · ${new Date(balance.as_of * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : ""}`],
          ["Estimated API use since", formatUsd(balance.used_usd ?? 0)],
        ]} />
        {balance.source === "provider_reported" && (balance.amount_usd == null || balance.used_usd == null) && (
          <p>{balance.amount_usd == null
            ? "Reported by the provider. Original deposit and account-wide charges are unknown."
            : "Reported by the provider. Account-wide charges are not reported."}</p>
        )}
        <BalanceCostNotice balance={balance} />
      </>}
      {credit && connected && balanceWithheld(provider, isAdmin) && <p>Only an admin can see this balance.</p>}
      {credit && !provider.balance_supported && <p>API balance needs the llm-bawt update.</p>}
      {credit && provider.balance_supported && spend && <div>
        <Pairs title={spend.source === "anthropic_reported" ? "Organization spend" : "Estimated spend in this app"} rows={[
          ["Today", formatUsd(spend.today_usd)],
          ["This month", formatUsd(spend.month_usd)],
        ]} />
        <p className="mt-2 text-caption">{spend.source === "anthropic_reported"
          ? "Reported by the provider in daily buckets, separate from the balance."
          : "Spend covers the whole period, separate from the balance."}</p>
      </div>}
      {signIn.length > 0 && <Pairs title="Sign-in" rows={signIn} />}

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
        {[provider.backend, provider.cached && "Cached", provider.fetched_at && `Fetched ${timeAgo(provider.fetched_at)}`].filter(Boolean).join(" · ")}
      </p>
      {!isAdmin ? <p className="text-body text-white/60">
        {signInFailed(account) ? "Only an admin can reconnect this account." : "Only an admin can change this account."}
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
