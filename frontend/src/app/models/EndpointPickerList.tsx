"use client";

import { Loader2 } from "lucide-react";
import { useMemo } from "react";

import { creditExpiry, EXPIRY_TEXT, nextCredit } from "@/app/providers/creditExpiry";
import { balanceLeftText } from "@/app/chat/usage/providerQuota";
import { useUsage } from "@/app/chat/useUsage";
import { endsIn } from "@/app/providers/creditRows";
import { balanceProviderForAccount } from "@/app/providers/ProviderConnections";
import { accountForAccessPath, accountLabel, useProviders, type ProviderDescriptor } from "@/app/providers/useProviders";
import type { ModelEndpoint } from "@/lib/api-types";

import { endpointName, groupEndpoints, isSelectable, routeDescriptor, visiblePickerEndpoints } from "./endpointOptions";
import { PROVIDER_META, ProviderIcon } from "./modelProviders";
import { EligibilityDot, PickerRow } from "./pickerParts";

/** Which key a section's models are paid with, what it has left and when that ends. */
function KeyCredit({ account }: { account: ProviderDescriptor }) {
  const balance = useUsage(null, balanceProviderForAccount(account)).data?.balance;
  const next = nextCredit(balance);
  const expiry = next?.expires_at != null ? creditExpiry(next) : null;
  if (!account.key?.last4 && !balance) return null;
  return (
    <p className="mt-0.5 flex flex-wrap gap-x-2 text-caption tabular-nums text-white/65">
      {account.key?.last4 && <span>{endsIn(account.key.last4)}</span>}
      {balance && <span className="text-white/85">{balanceLeftText(balance)}</span>}
      {expiry && <span className={expiry.tone ? EXPIRY_TEXT[expiry.tone] : undefined}>{expiry.span === "Expired" ? `Expired ${expiry.date}` : `Next expiry ${expiry.date}`}</span>}
    </p>
  );
}

export interface EndpointPickerListProps {
  endpoints: ModelEndpoint[] | undefined;
  value: number | null;
  query: string;
  onPick: (endpoint: ModelEndpoint) => void;
  /** Shown for a saved endpoint that is not in this runtime's list. */
  currentLabel?: string | null;
  loading?: boolean;
  error?: string | null;
  /** Compact desktop rows (the wide chat menu). */
  dense?: boolean;
}

/**
 * The endpoint picker body: one section per route, usable routes first. A
 * disconnected route is hidden unless selected. Other refused routes retain
 * their reason so the user can recover. The current selection stays visible.
 */
export function EndpointPickerList({
  endpoints,
  value,
  query,
  onPick,
  currentLabel,
  loading = false,
  error,
  dense = false,
}: EndpointPickerListProps) {
  const { providers } = useProviders();
  const sections = useMemo(
    () => groupEndpoints(
      visiblePickerEndpoints(endpoints ?? [], value),
      query,
      (key) => accountLabel(key, providers ?? []),
    ),
    [endpoints, query, value, providers],
  );
  const listed = value !== null && (endpoints ?? []).some((endpoint) => endpoint.id === value);
  const orphan = value !== null && !listed && !loading ? currentLabel || `Endpoint #${value}` : null;
  const needle = query.trim().toLowerCase();

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-8 text-caption text-white/40">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading models…
      </div>
    );
  }
  if (error) return <p className="px-3 py-8 text-center text-label text-red-300/80">{error}</p>;

  return (
    <>
      {orphan && (!needle || orphan.toLowerCase().includes(needle)) && (
        <section className="mb-1.5">
          <div className="px-2 py-1.5 text-caption font-medium uppercase tracking-wide text-amber-300/80">
            Current selection · not available on this runtime
          </div>
          <PickerRow title={orphan} selected disabled dense={dense} onClick={() => undefined} />
        </section>
      )}

      {sections.map((section) => {
        const meta = PROVIDER_META[section.provider] ?? PROVIDER_META.other;
        const reason = section.eligibility && section.eligibility.state !== "ok" && section.eligibility.state !== "local"
          ? section.eligibility.reason
          : null;
        const account = accountForAccessPath(section.accessPathKey, providers ?? []);
        return (
          <section key={section.key} className="mb-1.5">
            <div className="sticky top-0 z-[1] rounded-lg bg-slate-900 px-2 py-1.5">
              <div className="flex items-start gap-1.5">
                <ProviderIcon provider={section.provider} size={15} />
                {/* Wraps: the end of a long account name can be all that tells two apart. */}
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5">
                  {section.account ? (
                    <span className="min-w-0 text-label font-medium text-white/90 [overflow-wrap:anywhere]">{section.account}</span>
                  ) : null}
                  <span
                    className={section.account
                      ? "truncate text-caption text-white/65"
                      : "truncate text-caption font-medium uppercase tracking-wide"}
                    style={section.account ? undefined : { color: `color-mix(in srgb, ${meta.accent} 80%, white)` }}
                  >
                    {section.label}
                  </span>
                  <EligibilityDot eligibility={section.eligibility} />
                  {value !== null && section.endpoints.some((endpoint) => endpoint.id === value) ? (
                    <span className="shrink-0 rounded-full bg-emerald-400/15 px-1.5 text-caption text-emerald-200">current</span>
                  ) : null}
                </div>
                <span className="shrink-0 text-caption tabular-nums text-white/25">{section.endpoints.length}</span>
              </div>
              {account?.key ? <KeyCredit account={account} /> : null}
              {reason ? (
                <p className={section.selectable ? "mt-0.5 text-caption text-amber-200/70" : "mt-0.5 text-caption text-rose-200/75"}>
                  {reason}
                </p>
              ) : null}
            </div>
            <div className={dense ? "mt-0.5 space-y-0.5" : "mt-0.5 grid grid-cols-1 gap-0.5 sm:grid-cols-2 sm:gap-x-1"}>
              {section.endpoints.map((endpoint) => {
                const selected = endpoint.id === value;
                const upstream = endpoint.upstream_model_id && endpoint.upstream_model_id !== endpoint.model_key
                  ? endpoint.upstream_model_id
                  : endpoint.display_name && endpoint.display_name !== endpoint.model_key
                    ? endpoint.model_key
                    : null;
                return (
                  <PickerRow
                    key={endpoint.id}
                    title={endpointName(endpoint)}
                    detail={upstream ? <span className="font-mono">{upstream}</span> : null}
                    selected={selected}
                    disabled={!selected && !isSelectable(endpoint)}
                    dense={dense}
                    onClick={() => onPick(endpoint)}
                  />
                );
              })}
            </div>
          </section>
        );
      })}

      {sections.length === 0 && !orphan && (
        <p className="px-3 py-8 text-center text-label text-white/40">
          {needle ? "No models match your search." : "No models are set up for this runtime yet."}
        </p>
      )}
    </>
  );
}

/** Trigger text for a selected endpoint: model name plus its route. */
export function endpointTriggerParts(endpoint: ModelEndpoint) {
  const route = routeDescriptor(endpoint);
  return { name: endpointName(endpoint), route: route.label, provider: route.provider };
}
