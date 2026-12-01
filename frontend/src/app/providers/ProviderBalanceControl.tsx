"use client";

import { useId, useState, type FormEvent } from "react";
import { canSetManualBalance, type ProviderUsage } from "@/app/chat/useUsage";
import { formatUsd, uncountedTurnsNote } from "@/app/chat/usage/providerQuota";
import { forgetRecentBalanceUpdate } from "@/app/chat/usage/balanceEvents";
import { toolsApi } from "@/app/tools/api";

const BASE = "/api/chat/proxy/v1/usage";

export async function balanceRequest(provider: ProviderUsage, amount: number | null): Promise<void> {
  // Compatibility with the anchored Anthropic report on the preceding service
  // version. Once that service is replaced, every provider uses the same API.
  if (provider.kind === "spend" && provider.provider === "anthropic_api") {
    if (amount == null) await toolsApi.deleteRuntimeSetting("global", "anthropic_api_balance_anchor");
    else await toolsApi.setRuntimeSetting("global", "anthropic_api_balance_anchor", { amount_usd: amount });
    return;
  }
  const response = await fetch(`${BASE}/${encodeURIComponent(provider.provider)}/balance`, {
    method: amount == null ? "DELETE" : "PUT",
    headers: amount == null ? undefined : { "Content-Type": "application/json" },
    body: amount == null ? undefined : JSON.stringify({ amount_usd: amount }),
  });
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const detail = payload && typeof payload === "object" && "detail" in payload && typeof payload.detail === "string"
      ? payload.detail : `Balance request failed (${response.status})`;
    throw new Error(detail);
  }
}

/** One balance writer shared by connected account cards and the chat popover.
 * Only the server stamps the anchor time; native credit remains authoritative. */
export default function ProviderBalanceControl({ provider, onSaved, compact = false, anchorId, focusOnMount = false }: {
  provider: ProviderUsage;
  onSaved: () => void | Promise<void>;
  compact?: boolean;
  anchorId?: string;
  focusOnMount?: boolean;
}) {
  const inputId = useId();
  const [amount, setAmount] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const supported = canSetManualBalance(provider);
  // An estimate missing uncounted turns is an upper bound: never suggest it as the credit to re-enter.
  const uncounted = provider.balance ? uncountedTurnsNote(provider.balance) : null;
  const native = provider.balance?.source === "provider_reported" ||
    (provider.balance_supported === true && provider.manual_balance_supported === false);

  async function refreshNative() {
    setSaving(true);
    setMessage(null);
    try {
      await onSaved();
      setMessage({ text: "Provider balance refreshed.", error: false });
    } catch {
      setMessage({ text: "Provider balance could not be refreshed.", error: true });
    } finally {
      setSaving(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const value = Number(amount);
    if (amount.trim() === "" || !Number.isFinite(value) || value < 0) {
      setMessage({ text: "Enter a non-negative USD balance.", error: true });
      return;
    }
    setSaving(true);
    setMessage(null);
    let saved = false;
    try {
      await balanceRequest(provider, value);
      saved = true;
      forgetRecentBalanceUpdate(provider.provider);
      setAmount("");
      await onSaved();
      setMessage({ text: "Balance set as of now. New recorded API turns reduce the estimate.", error: false });
    } catch (error) {
      setMessage({ text: saved ? "Balance saved, but current credit could not be refreshed. Refresh the account to see it."
        : error instanceof Error ? error.message : "Could not set balance", error: true });
    } finally {
      setSaving(false);
    }
  }

  async function clear() {
    if (!window.confirm(`Remove the ${provider.display_name} balance estimate?`)) return;
    setSaving(true);
    setMessage(null);
    let cleared = false;
    try {
      await balanceRequest(provider, null);
      cleared = true;
      forgetRecentBalanceUpdate(provider.provider);
      setAmount("");
      await onSaved();
      setMessage({ text: "Balance estimate removed.", error: false });
    } catch (error) {
      setMessage({ text: cleared ? "Balance removed, but the account could not be refreshed." : error instanceof Error ? error.message : "Could not clear balance", error: true });
    } finally {
      setSaving(false);
    }
  }

  if (native) return <div id={anchorId} className="mt-3 scroll-mt-24 border-t border-white/10 pt-3">
    <p className="text-caption leading-5 text-white/60">Credit is reported by the provider; it refreshes when this account opens and after its API turns.</p>
    <button type="button" disabled={saving} onClick={() => void refreshNative()}
      className="mt-3 min-h-11 rounded-lg bg-cyan-500/20 px-4 text-body font-medium text-cyan-200 hover:bg-cyan-500/30 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40">
      {saving ? "Refreshing…" : "Refresh balance"}
    </button>
    {message && <p role={message.error ? "alert" : "status"} className="mt-2 text-caption text-white/75">{message.text}</p>}
  </div>;

  return <form id={anchorId} onSubmit={(event) => void save(event)} className="mt-3 scroll-mt-24 border-t border-white/10 pt-3">
    <label htmlFor={inputId} className="block text-body font-medium text-white/85">
      {compact ? "Current balance" : provider.display_name + " · " + (native ? "Fallback balance" : "Set balance")} (USD)
    </label>
    <p className="mt-1 text-caption leading-5 text-white/60">
      {native ? "The provider's live credit is shown above. A manual balance is a fallback if the provider's balance API is unavailable."
        : compact ? "Enter the credit left now; recorded API turns will reduce this estimate."
          : "Enter your current credit now. Saving starts a new estimate from this app’s recorded API turns; re-enter after a top-up or drift."}
    </p>
    {uncounted && <p className="mt-2 text-caption leading-5 text-amber-300/90">The current estimate has {uncounted} and may be too high. Enter the credit your provider console shows, not the estimate.</p>}
    {!supported && <p className="mt-2 text-caption text-amber-300">The llm-bawt update is needed before a balance can be saved.</p>}
    <div className={`mt-3 flex gap-2 ${compact ? "flex-col" : "flex-wrap items-center"}`}>
      <input id={inputId} type="number" inputMode="decimal" min="0" step="0.01"
        value={amount} onChange={(event) => setAmount(event.target.value)} autoFocus={focusOnMount}
        placeholder={provider.balance?.remaining_usd != null && !uncounted ? formatUsd(provider.balance.remaining_usd) : "USD"}
        disabled={!supported || saving}
        className={`${compact ? "w-full" : "w-36"} min-h-11 min-w-0 rounded-lg border border-white/20 bg-slate-950 px-3 text-reading text-white focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40`} />
      <button type="submit" disabled={saving || !supported} className="min-h-11 rounded-lg bg-cyan-500/20 px-4 text-body font-medium text-cyan-200 hover:bg-cyan-500/30 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40">
        {saving ? "Saving…" : compact ? "Set as of now" : "Set balance as of now"}
      </button>
      {!compact && provider.balance?.source === "bawt_recorded_estimate" &&
        <button type="button" disabled={saving || !supported} onClick={() => void clear()}
          className="min-h-11 rounded-lg px-3 text-body text-white/60 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40">Clear</button>}
    </div>
    {message && <p role={message.error ? "alert" : "status"} className="mt-2 text-caption text-white/75">{message.text}</p>}
  </form>;
}
