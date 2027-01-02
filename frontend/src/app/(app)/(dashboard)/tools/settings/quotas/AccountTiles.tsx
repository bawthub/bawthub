"use client";

/**
 * TASK-4711: the Limits section. One tile per account with everything on it,
 * under its provider: subscriptions first, then API keys. Tiles of a kind share
 * one layout and width at every size; the data only changes their height.
 * Home, the Limits popup and the Limits page all draw this.
 */
import clsx from "clsx";
import { Pencil } from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import Link from "@/lib/AppLink";
import { reportName, type UsageLimit } from "@/app/chat/useUsage";
import { balanceAmount } from "@/app/chat/usage/providerQuota";
import { formatUsd } from "@/lib/format";
import { creditExpiry, hasExpired, nextCredit, type CreditExpiry } from "@/app/providers/creditExpiry";
import { endsIn } from "@/app/providers/creditRows";
import { ProviderKeyForm } from "@/app/providers/ProviderBalanceControl";
import { CliOauthFlow } from "@/app/providers/ProviderConnections";
import { isClaudeAccountId } from "@/app/providers/useProviders";
import { formatDuration } from "@/lib/dates";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import { quotaLimitLabel, shownLimits } from "../../_components/quotaCards";
import { accountGroups, accountProblem, canEditBalance, isApiCredit, isConnected, isLimitCritical, limitValue, missingValue, signInFailed, type Account } from "./accounts";
import { DetailDialog } from "./usageParts";
import "./accountTiles.css";

const DAY_MS = 86_400_000;

/** "3:00 PM" today, "Wed 3:00 PM" within a week, else "Jan 12, 3:00 PM". */
function resetAt(unixSeconds: number, now: number): string {
  const part = (time: number, options: Intl.DateTimeFormatOptions) =>
    new Date(time).toLocaleString("en-US", { timeZone: viewerTimeZone(), ...options });
  const at = unixSeconds * 1000, day = { month: "short", day: "numeric" } as const, weekday = { weekday: "short" } as const;
  const time = part(at, { hour: "numeric", minute: "2-digit" });
  if (part(at, day) === part(now, day)) return time;
  // A week from now is the same weekday as today, so it needs its date.
  return at - now < 7 * DAY_MS && part(at, weekday) !== part(now, weekday) ? `${part(at, weekday)} ${time}` : `${part(at, day)}, ${time}`;
}

const tileLimits = (account: Account) => isConnected(account) ? shownLimits(account.provider) : [];
const nearlyUsed = (limit: UsageLimit) => limit.id !== "credit_balance" && isLimitCritical(limit);

/** The tile's color: red or yellow for a problem, a nearly used limit, or credit about to end. */
export function accountTone(account: Account, now = Date.now()): "error" | "warning" | null {
  const { provider } = account;
  const problem = accountProblem(account, now);
  if (problem) return problem.tone;
  if (provider.error) return "error";
  if (!isApiCredit(account)) return tileLimits(account).some(nearlyUsed) ? "error" : null;
  const tone = creditExpiry(nextCredit(provider.balance, now), now).tone;
  return tone === "now" ? "error" : tone && "warning";
}

interface TileProps {
  account: Account;
  now: number;
  /** For someone who can't change or reconnect an account. */
  readOnly: boolean;
  onEdit: () => void;
  onReconnect: () => void;
  /** Opens what the tile leaves out: sign-in, longer spend and hiding (Limits page). */
  onDetails?: () => void;
  /** Runs when a link leaves for the Limits page. */
  onLeave?: () => void;
}

function Details({ account, onDetails }: TileProps) {
  return onDetails && (
    <button type="button" className="lim-act" aria-haspopup="dialog" aria-label={`Details for ${reportName(account.provider)}`} onClick={onDetails}>Details</button>
  );
}

function Problem({ account, now, readOnly, onReconnect, onDetails, onLeave }: TileProps) {
  const { provider } = account;
  const problem = accountProblem(account, now);
  if (!problem && !provider.error) return null;
  const label = `Reconnect ${reportName(provider)}`;
  const reconnect = isClaudeAccountId(provider.provider) ? onReconnect : onDetails;
  return (
    <div className={clsx("lim-issue", problem?.tone !== "warning" && "error")}>
      <span>{[problem?.text, provider.error].filter(Boolean).join(" ")}</span>
      {!readOnly && !isApiCredit(account) && signInFailed(account) && (reconnect
        ? <button type="button" className="lim-act" aria-haspopup="dialog" aria-label={label} onClick={reconnect}>Reconnect</button>
        : <Link href="/ops/limits" className="lim-act" aria-label={label} onClick={onLeave}>Reconnect</Link>)}
    </div>
  );
}

const expiryClass = ({ tone }: CreditExpiry) => tone && `lim-${tone}`;

function CreditTile({ several, ...props }: TileProps & {
  /** Its provider has other keys too, so the tile is named after the key. */
  several: boolean;
}) {
  const { account, now, readOnly, onEdit } = props;
  const { provider } = account;
  const { key, balance, spend } = provider;
  const named = !!key && (several || reportName(provider) !== provider.display_name);
  const ends = endsIn(key?.last4);
  const live = (balance?.credits ?? []).filter((credit) => credit.remaining_usd > 0 && !hasExpired(credit, now));
  const next = live.length > 1 ? null : nextCredit(balance, now);
  const expiry = next && creditExpiry(next, now);
  const identity = [named && provider.display_name, ends, balance?.source === "bawt_recorded_estimate" && "est."].filter(Boolean).join(" · ");
  const editable = !readOnly && canEditBalance(account);
  return <>
    <div className="lim-top">
      <h4 className="lim-name">{named ? key!.name : provider.display_name}</h4>
      {balance ? <div className="lim-big">{balanceAmount(balance)}</div> : <div className="lim-sub">{missingValue(account, readOnly)}</div>}
    </div>
    <div className="lim-sub lim-detail">
      {identity && <span className="lim-ident">{identity}</span>}
      {spend && <span>{formatUsd(spend.seven_day_usd)} in 7 days</span>}
      {expiry && <span className={clsx("lim-ends", expiryClass(expiry))}>{hasExpired(next, now) ? "Expired" : "Expires"} {expiry.at}</span>}
      {(editable || props.onDetails) && <span className="lim-actions">
        {editable && (
          <button type="button" className="lim-act" aria-haspopup="dialog" onClick={onEdit}
            aria-label={`${balance ? "Edit" : "Set"} balance for ${reportName(provider)}`}>
            <Pencil className="h-3 w-3" aria-hidden="true" />{balance ? "Edit" : "Set balance"}
          </button>
        )}
        <Details {...props} />
      </span>}
    </div>
    {balance && live.length > 1 && <ul className="lim-sub lim-grants">
      {live.map((credit, index) => {
        const ending = creditExpiry(credit, now);
        return (
          <li key={index} className={clsx(expiryClass(ending))}>
            <b>{balanceAmount(balance, credit.remaining_usd)}</b>
            <span>{credit.expires_at == null ? "never ends" : `${ending.span} · ${ending.at}`}</span>
          </li>
        );
      })}
    </ul>}
    <Problem {...props} />
  </>;
}

/** The all-models weekly limit leads; without one, whichever comes first. */
const leadLimit = (limits: UsageLimit[]) =>
  limits.find((limit) => limit.id === "weekly_all") ?? limits.find((limit) => limit.window === "7d") ?? limits[0];

/** "Weekly", "5-hour", or "Fable" for a weekly limit on one model. */
const shortLabel = (limit: UsageLimit) =>
  quotaLimitLabel(limit).replace(/ limit$/i, "").replace(/ · all models$/i, "").replace(/^Weekly · /i, "");

function LimitBar({ limit }: { limit: UsageLimit }) {
  if (limit.id === "credit_balance") return null;
  const used = limit.used_pct ?? 0;
  return (
    <div className="lim-bar" aria-hidden="true">
      <i className={clsx(nearlyUsed(limit) ? "high" : used >= 50 && "mid")} style={{ width: `${Math.min(100, Math.max(0, used))}%` }} />
    </div>
  );
}

function resetText(limit: UsageLimit, now: number, countdown = false): string | null {
  if (limit.resets_at == null) return null;
  const left = limit.resets_at - now / 1000;
  if (left <= 0) return "Resetting now";
  return `Resets ${resetAt(limit.resets_at, now)}${countdown ? ` · in ${formatDuration(left, { wholeMinutes: true })}` : ""}`;
}

function SubscriptionTile(props: TileProps) {
  const { account, now, onDetails } = props;
  const limits = tileLimits(account);
  const lead = leadLimit(limits) as UsageLimit | undefined;
  const others = limits.filter((limit) => limit !== lead);
  const reset = lead && resetText(lead, now, true);
  return <>
    <div className="lim-top">
      <h4 className="lim-name">{account.provider.display_name}</h4>
      {lead ? <div className={clsx("lim-big", nearlyUsed(lead) && "high")}><small>{shortLabel(lead)}</small> {limitValue(lead)}</div>
        : <div className="lim-sub">{missingValue(account)}</div>}
    </div>
    {lead && <LimitBar limit={lead} />}
    {(reset || onDetails) && <div className="lim-sub lim-detail">
      {reset && <span>{reset}</span>}
      {onDetails && <span className="lim-actions"><Details {...props} /></span>}
    </div>}
    {others.length > 0 && <ul className="lim-others">
      {others.map((limit) => {
        const resets = resetText(limit, now);
        return (
          <li key={limit.id}>
            <div className="lim-sub lim-other"><span>{shortLabel(limit)}</span> <b className={clsx(nearlyUsed(limit) && "high")}>{limitValue(limit)}</b></div>
            <LimitBar limit={limit} />
            {resets && <div className="lim-reset">{resets}</div>}
          </li>
        );
      })}
    </ul>}
    <Problem {...props} />
  </>;
}

export function AccountTiles({ accounts, readOnly = false, onReconnected, onRenamed, onDetails, onLeave, linked, onLinkedClosed }: {
  accounts: Account[];
  readOnly?: boolean;
  onReconnected?: () => void;
  /** A key got another name: read the reports that carry it again. */
  onRenamed: () => void | Promise<void>;
  onDetails?: (provider: string) => void;
  /** Runs when a tile's link leaves for the Limits page. */
  onLeave?: () => void;
  /** The account a link asks to set the balance of (the chat links to one). */
  linked?: string | null;
  onLinkedClosed?: () => void;
}) {
  const now = useMinuteNow();
  // Which opening of the form is on screen, so a slow save from one that was
  // closed can't close the next.
  const [editing, setEditing] = useState<{ provider: string; opening: number } | null>(null);
  const [reconnecting, setReconnecting] = useState<string | null>(null);
  const openings = useRef(0);
  const shown = editing ?? (linked ? { provider: linked, opening: 0 } : null);
  const editAccount = shown && !readOnly ? accounts.find((account) => account.provider.provider === shown.provider && canEditBalance(account)) : undefined;
  const close = () => { setEditing(null); onLinkedClosed?.(); };
  const current = useRef(shown?.opening);
  useEffect(() => { current.current = shown?.opening; });
  const reconnectAccount = readOnly ? undefined : accounts.find((account) => account.provider.provider === reconnecting);

  const credit = accounts.filter(isApiCredit);
  const several = (account: Account) => !!account.provider.key && credit.some((other) =>
    other !== account && other.provider.key?.provider === account.provider.key!.provider);
  const tile = (account: Account): TileProps => {
    const id = account.provider.provider;
    return {
      account, now, readOnly, onLeave,
      onEdit: () => setEditing({ provider: id, opening: ++openings.current }),
      onReconnect: () => setReconnecting(id),
      onDetails: onDetails && (() => onDetails(id)),
    };
  };
  return (
    <div className="lim">
      {accountGroups(accounts).map(({ label, subscriptions, keys }) => (
        <section key={label ?? ""} aria-label={label ?? "Accounts"} className="lim-group" style={{ "--lim-cards": subscriptions.length + keys.length } as CSSProperties}>
          {label && <h3 className="lim-provider">{label}</h3>}
          {subscriptions.map((account) => (
            <article key={account.provider.provider} className={clsx("lim-tile", accountTone(account, now))}>
              <SubscriptionTile {...tile(account)} />
            </article>
          ))}
          {keys.length > 0 && <div className="lim-keys">
            {keys.map((account) => (
              <article key={account.provider.provider} className={clsx("lim-tile", accountTone(account, now))}>
                <CreditTile {...tile(account)} several={several(account)} />
              </article>
            ))}
          </div>}
        </section>
      ))}
      {shown && editAccount && (
        <DetailDialog key={shown.opening} title={reportName(editAccount.provider)} onClose={close}>
          <ProviderKeyForm provider={editAccount.provider} focusOnMount onCancel={close}
            onSaved={async ({ renamed }) => {
              if (renamed) await onRenamed();
              if (current.current === shown.opening) close();
            }} />
        </DetailDialog>
      )}
      {reconnectAccount && (
        <DetailDialog title={`Reconnect ${reportName(reconnectAccount.provider)}`} onClose={() => setReconnecting(null)}>
          <CliOauthFlow providerId={reconnectAccount.provider.provider} onDone={onReconnected} onCancel={() => setReconnecting(null)} />
        </DetailDialog>
      )}
    </div>
  );
}
