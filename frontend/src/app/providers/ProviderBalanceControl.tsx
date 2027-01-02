"use client";

import { SecretField } from "@/lib/ui/SecretField";
import { confirmAction } from "@/lib/ui/confirmAction";
import { requestJson } from "@/lib/apiClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { notify } from "@/lib/notifications/notify";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { canSetManualBalance, reportName, reportsOwnBalance, type ProviderUsage, type UsageCredit } from "@/app/chat/useUsage";
import { uncountedTurnsNote } from "@/app/chat/usage/providerQuota";
import { applySavedBalance } from "@/app/chat/usage/balanceEvents";
import { hasExpired } from "@/app/providers/creditExpiry";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { viewerTimeZone, zonedLocal } from "@/lib/viewerTimeZone";
import { Button } from "@/lib/ui/Button";
import { useSaveSection } from "@/lib/ui/SaveBar";
import { useQueryClient } from "@tanstack/react-query";
import { endsIn } from "./creditRows";
import { providersApi, type ProviderKey } from "./useProviders";

const BASE = "/api/chat/proxy/v1/usage";

/** Dated credits. Leaving out every amount changes only the dates. */
export type CreditInput = { amount_usd?: number; expires_at: number | null };

/** Resolves with the server's fresh usage report for the account. `null` removes the balance.
 * `expected`: the version the edit started from; refused if the balance changed since. */
export function balanceRequest(provider: string, credits: CreditInput[] | null, expected?: string | null): Promise<unknown> {
  return requestJson<unknown>(`${BASE}/${encodeURIComponent(provider)}/balance`, failureShownByCaller({
    method: credits ? "PUT" : "DELETE",
    body: credits ? JSON.stringify({ credits, expected }) : undefined,
  }), "Balance request failed");
}

const words = (error: unknown) => error instanceof Error ? error.message : "The server gave no reason";

/** The balance part of an account, whoever is looking: the provider's own credit
 * to refresh, or the key form for an admin. */
export default function ProviderBalanceControl({ provider, onSaved, compact = false, focusOnMount = false }: {
  provider: ProviderUsage;
  /** The saved balance is already in place everywhere it's shown when this runs. */
  onSaved: () => void | Promise<void>;
  compact?: boolean;
  focusOnMount?: boolean;
}) {
  const canManage = useIsAdmin();
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  async function refreshNative() {
    setRefreshing(true);
    setMessage(null);
    try {
      await onSaved();
      setMessage({ text: "Provider balance refreshed.", error: false });
    } catch {
      setMessage({ text: "Provider balance could not be refreshed.", error: true });
    } finally {
      setRefreshing(false);
    }
  }

  // Reading the provider's own credit is anyone's; setting an estimate is not.
  if (reportsOwnBalance(provider)) return <div>
    <p className="text-caption leading-5 text-white/60">Credit is reported by the provider; it refreshes when this account opens and after its API turns.</p>
    <Button type="button" className="mt-3 min-h-11" loading={refreshing} onClick={() => void refreshNative()}>Refresh balance</Button>
    {message && <p role={message.error ? "alert" : "status"} className="mt-2 text-caption text-white/75">{message.text}</p>}
  </div>;
  if (!canManage) return <p className="mt-3 text-caption text-white/60">Only an admin can set this balance.</p>;
  return <ProviderKeyForm provider={provider} compact={compact} focusOnMount={focusOnMount} onSaved={onSaved} />;
}

interface CreditFields {
  id: number;
  amount: string;
  /** Wall clock in the viewer's zone, as a datetime-local field holds it. */
  ends: string;
  /** Where this credit is in the saved balance, and what its fields said then. */
  saved?: { index: number; amount: string; ends: string; expires_at: number | null };
}

function creditFields(credits: UsageCredit[], zone: string): CreditFields[] {
  const rows = credits.flatMap((credit, index) => {
    if (hasExpired(credit) || credit.remaining_usd <= 0 && credits.length > 1) return [];
    const amount = credit.remaining_usd.toFixed(2);
    const ends = credit.expires_at == null ? "" : zonedLocal(new Date(credit.expires_at * 1000).toISOString(), zone);
    return [{ id: index, amount, ends, saved: { index, amount, ends, expires_at: credit.expires_at } }];
  });
  return rows.length ? rows : [{ id: 0, amount: "", ends: "" }];
}

/** Untouched dates keep their exact second; the field only shows minutes. */
const endsAt = (row: CreditFields): number | null =>
  row.saved && row.ends === row.saved.ends ? row.saved.expires_at
    : row.ends ? Math.floor(new Date(row.ends).getTime() / 1000) : null;

/** What the credit fields ask for: nothing, new dates only, or a new balance as of now. */
export function creditChange(rows: CreditFields[], credits: UsageCredit[], now = Date.now()): { error: string } | { credits: CreditInput[] | null } {
  const filled = rows.filter((row) => row.saved || row.amount.trim() || row.ends);
  if (!filled.length) return { credits: null };
  for (const row of filled) {
    const amount = Number(row.amount);
    if (!row.amount.trim() || !Number.isFinite(amount) || amount < 0) return { error: "Check the amount in USD." };
    if (row.ends !== (row.saved?.ends ?? "") && row.ends && !(new Date(row.ends).getTime() > now)) return { error: "Choose an expiry that hasn't passed." };
  }
  const shown = creditFields(credits, viewerTimeZone()).filter((row) => row.saved);
  const sameCredits = filled.length === shown.length && filled.every((row, i) => row.saved?.index === shown[i].saved?.index);
  if (sameCredits && filled.every((row) => row.amount === row.saved!.amount)) {
    if (filled.every((row) => row.ends === row.saved!.ends)) return { credits: null };
    return { credits: credits.map((credit, index) => {
      const row = filled.find((field) => field.saved!.index === index);
      return { expires_at: row ? endsAt(row) : credit.expires_at };
    }) };
  }
  return { credits: filled.map((row) => ({ amount_usd: Number(row.amount), expires_at: endsAt(row) })) };
}

function zoneName(zone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longGeneric" })
    .formatToParts(new Date()).find((part) => part.type === "timeZoneName")?.value ?? zone;
}

const field = "min-h-11 w-full min-w-0 rounded-lg border border-white/20 bg-white/[0.045] px-3 text-reading text-white placeholder:text-white/35 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40";
const labelText = "mb-1 block text-label text-white/85";

/** The one form for an API key's name, credit and expiry dates: to add a key, to
 * edit one, or (compact) to enter a first balance in the chat popover. */
export function ProviderKeyForm({ provider, accountKey = provider?.key, adding, compact = false, focusOnMount = false, onSaved, onCancel }: {
  /** Its usage report; null when that can't be read, which leaves only the name. */
  provider: ProviderUsage | null;
  accountKey?: ProviderKey | null;
  /** Add a key to this provider instead. */
  adding?: { id: string; name: string; tracksCredit: boolean; keyLabel?: string; hint?: string };
  compact?: boolean;
  focusOnMount?: boolean;
  /** Runs once everything is saved. `renamed`: names elsewhere need reading again. */
  onSaved: (change: { renamed: boolean; name: string }) => void | Promise<void>;
  onCancel?: () => void;
}) {
  const queryClient = useQueryClient();
  const formId = useId();
  const zone = viewerTimeZone();
  const balance = provider?.balance ?? null;
  const savedCredits: UsageCredit[] = balance?.credits?.length ? balance.credits
    : balance ? [{ amount_usd: balance.amount_usd ?? balance.remaining_usd, remaining_usd: balance.remaining_usd, expires_at: null }] : [];
  // What the form opened with: turns keep lowering the balance while someone types.
  const [credits, setCredits] = useState(savedCredits);
  const [version, setVersion] = useState(balance?.version);
  const [rows, setRows] = useState(() => creditFields(savedCredits, zone));
  // The report can arrive after the form: fill in the credit, which wasn't
  // shown until now, and leave what was already typed.
  const [hasReport, setHasReport] = useState(!!provider);
  if (provider && !hasReport) {
    setHasReport(true);
    setCredits(savedCredits);
    setVersion(balance?.version);
    setRows(creditFields(savedCredits, zone));
  }
  const [savedName, setSavedName] = useState(accountKey?.name ?? adding?.name ?? "");
  const [name, setName] = useState(savedName);
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const tracksCredit = adding ? adding.tracksCredit : !!provider && canSetManualBalance(provider);
  // Decided once, so credit fields that appear later don't take the cursor.
  const [focusOn] = useState(!focusOnMount ? null : adding || !tracksCredit ? "name" : "credit");
  const title = provider ? reportName(provider) : accountKey?.name ?? adding?.name ?? "This account";
  // An estimate missing uncounted turns is an upper bound, not the credit to re-enter.
  const uncounted = balance ? uncountedTurnsNote(balance) : null;
  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => { onScreen.current = false; };
  }, []);

  const pristine = creditFields(credits, zone);
  const dirty = name !== savedName || !!apiKey || rows.length !== pristine.length ||
    rows.some((row, i) => row.amount !== pristine[i].amount || row.ends !== pristine[i].ends);
  const discard = () => { setName(savedName); setApiKey(""); setRows(pristine); setMessage(null); };
  useSaveSection({ dirty, discard });

  const change = (id: number, part: Partial<CreditFields>) => setRows((now) => now.map((row) => row.id === id ? { ...row, ...part } : row));

  /** The server refused: said in the form, or as a notice once the form is closed. */
  function refused(what: string, error: unknown) {
    if (onScreen.current) setMessage({ text: words(error), error: true });
    else notify.error(words(error), { title: what, source: "usage" });
  }

  async function finish(renamed: boolean, text: string, problem: string) {
    try {
      await onSaved({ renamed, name: name.trim() });
      setMessage({ text, error: false });
    } catch {
      setMessage({ text: problem, error: true });
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const newName = name.trim();
    if ((accountKey || adding) && !compact && !newName) { setMessage({ text: "Enter a name.", error: true }); return; }
    if (adding && !apiKey.trim()) { setMessage({ text: "Enter the API key.", error: true }); return; }
    const asked = tracksCredit ? creditChange(rows, credits) : { credits: null };
    if ("error" in asked) { setMessage({ text: asked.error, error: true }); return; }
    const renames = !adding && !compact && !!accountKey && newName !== savedName;
    // The chat's form is only an amount: sending nothing would look saved.
    if (!accountKey && !adding && !balance && !asked.credits) { setMessage({ text: "Check the amount in USD.", error: true }); return; }
    if (!adding && !renames && !asked.credits) { await finish(false, "Nothing changed.", ""); return; }

    setSaving(true);
    setMessage(null);
    try {
      if (adding) {
        try {
          await providersApi.addKey(adding.id, { name: newName, api_key: apiKey.trim(),
            ...(asked.credits ? { credits: asked.credits as { amount_usd: number; expires_at: number | null }[] } : {}) });
        } catch (error) { refused(`${newName} wasn't added`, error); return; }
        setApiKey("");
        await finish(true, `${newName} added.`, `${newName} added, but the list could not be refreshed.`);
        return;
      }
      if (renames) {
        try { await providersApi.renameKey(accountKey!.id, newName); }
        catch (error) { refused(`${title} wasn't renamed`, error); return; }
        setSavedName(newName);
        setName(newName);
      }
      if (asked.credits) {
        try {
          const reply = await balanceRequest(provider!.provider, asked.credits, version);
          applySavedBalance(queryClient, provider!.provider, reply);
          const saved = (reply as ProviderUsage | null)?.balance;
          const now = saved?.credits ?? [];
          setCredits(now);
          setVersion(saved?.version);
          setRows(creditFields(now, zone));
        } catch (error) {
          refused(`${title} balance wasn't saved`, error);
          if (renames) await Promise.resolve(onSaved({ renamed: true, name: newName })).catch(() => {});
          return;
        }
      }
      await finish(renames, `${accountKey ? newName : "Balance"} saved.`, "Saved, but the account could not be refreshed. Refresh it to see the change.");
    } finally {
      setSaving(false);
    }
  }

  async function clear() {
    if (!(await confirmAction({ title: `Remove the ${title} balance estimate?`, confirmLabel: "Remove estimate" }))) return;
    setSaving(true);
    setMessage(null);
    try {
      try {
        applySavedBalance(queryClient, provider!.provider, await balanceRequest(provider!.provider, null));
      } catch (error) { refused(`${title} balance wasn't removed`, error); return; }
      setCredits([]);
      setVersion(null);
      setRows(creditFields([], zone));
      await finish(false, "Balance estimate removed.", "Balance removed, but the account could not be refreshed.");
    } finally {
      setSaving(false);
    }
  }

  const named = !compact && !!(accountKey || adding);
  const several = rows.length > 1;
  return <form onSubmit={(event) => void save(event)} className="space-y-2.5 text-body text-white/75">
    <div className="@container"><div className="grid gap-2.5 @[26rem]:grid-cols-[1fr_1.2fr]">
      {named && <>
        <label className="min-w-0"><span className={labelText}>Name</span>
          <input type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={50} autoComplete="off" disabled={saving}
            autoFocus={focusOn === "name"} className={field} /></label>
        {adding ? <label className="min-w-0"><span className={labelText}>{adding.keyLabel ?? "API key"}</span>
          <SecretField value={apiKey} onChange={(event) => setApiKey(event.target.value)} disabled={saving} className={field} /></label>
          : <div className="min-w-0"><span className={labelText}>API key</span>
            <span className={`${field} flex items-center border-white/10 text-white/60`}>{endsIn(accountKey?.last4) ?? "Saved"}</span></div>}
      </>}
      {tracksCredit && rows.map((row, index) => <div key={row.id} role="group" aria-label={several ? `Credit ${index + 1}` : undefined} className="contents">
        <div className={compact ? "col-span-full min-w-0" : "min-w-0"}>
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor={`${formId}-amount-${row.id}`} className={labelText}>{compact ? "Current balance (USD)" : several ? `Credit ${index + 1} left in USD` : "Credit left in USD"}</label>
            {several && <button type="button" disabled={saving} aria-label={`Remove credit ${index + 1}`} onClick={() => setRows((now) => now.filter((other) => other.id !== row.id))}
              className="relative text-caption text-white/65 underline-offset-2 after:absolute after:-inset-x-2 after:-inset-y-3 hover:text-white hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40">Remove</button>}
          </div>
          <input id={`${formId}-amount-${row.id}`} type="text" inputMode="decimal" value={row.amount} disabled={saving}
            onChange={(event) => change(row.id, { amount: event.target.value })} autoFocus={focusOn === "credit" && index === 0}
            placeholder={compact ? "USD" : "Optional"} autoComplete="off" className={`${field} tabular-nums`} />
        </div>
        {!compact && <label htmlFor={`${formId}-ends-${row.id}`} className="min-w-0">
          <span className={labelText}>{index === 0 ? `Credit expires · ${zoneName(zone)}` : "Credit expires"}</span>
          <input id={`${formId}-ends-${row.id}`} type="datetime-local" value={row.ends} disabled={saving}
            onChange={(event) => change(row.id, { ends: event.target.value })} className={field} />
        </label>}
      </div>)}
    </div></div>
    {tracksCredit && !compact && rows.length < 20 && (
      <button type="button" disabled={saving} onClick={() => setRows((now) => [...now, { id: Math.max(credits.length, ...now.map((row) => row.id)) + 1, amount: "", ends: "" }])}
        className="inline-flex min-h-9 items-center text-caption font-medium text-cyan-300 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40 pointer-coarse:min-h-11">
        Add another credit
      </button>
    )}
    <p className="text-caption leading-5 text-white/65">
      {adding ? adding.hint : uncounted ? `The estimate has ${uncounted}. Enter the credit your provider console shows, not the estimate.`
        : tracksCredit ? "Enter the credit left now; recorded API turns count down from it." : provider && !accountKey ? "The llm-bawt update is needed before a balance can be saved." : null}
    </p>
    {message && <p role={message.error ? "alert" : "status"} className={message.error ? "text-label text-red-300" : "text-label text-emerald-300"}>{message.text}</p>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      {!compact && balance?.source === "bawt_recorded_estimate" && <Button type="button" variant="secondary" className="mr-auto min-h-11" disabled={saving} onClick={() => void clear()}>Clear</Button>}
      {onCancel && <Button type="button" variant="secondary" className="min-h-11" onClick={() => { discard(); onCancel(); }}>Cancel</Button>}
      <Button variant="primary" type="submit" className="min-h-11" loading={saving} disabled={!tracksCredit && !named}>{adding ? "Add key" : compact ? "Set as of now" : "Save"}</Button>
    </div>
  </form>;
}
