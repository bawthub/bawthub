"use client";

import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Loader2 } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactElement } from "react";
import { Sheet } from "@/app/(app)/(dashboard)/tools/settings/quotas/usageParts";
import { canSetManualBalance, useUsage } from "@/app/chat/useUsage";
import { bannerQuotas } from "@/app/chat/usage/providerQuota";
import { Button } from "@/lib/ui/Button";
import { confirmAction } from "@/lib/ui/confirmAction";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { CreditBreakdown, CreditHeader, CreditRow, endsIn, rowAction, rowActions } from "./creditRows";
import { ProviderKeyForm } from "./ProviderBalanceControl";
import { ApiKeyFlow, balanceProviderForAccount, HealthLine, ProviderAccountCard, statusDot } from "./ProviderConnections";
import {
  adaptersForVendor, adapterWanted, isClaudeAccountId, providerDisconnectEffect, providersApi, useProviders,
  type ProviderDescriptor, type ProviderKey,
} from "./useProviders";

type KeyAccount = ProviderDescriptor & { key: ProviderKey };

const isKeyAccount = (account: ProviderDescriptor): account is KeyAccount => !!account.key;

/** Provider accounts: one list of keys per API provider, a card for every other
 * login and for a provider with no key yet. The server lists later Claude
 * subscriptions last; here they follow the first, then the button for another. */
export function ProviderAccountList({ accounts: listed, addsClaude = true, onChanged }: { accounts: readonly ProviderDescriptor[]; addsClaude?: boolean; onChanged: () => void }) {
  const canManage = useIsAdmin();
  const claude = listed.filter((account) => isClaudeAccountId(account.id));
  const accounts = listed.flatMap((account) => account === claude[0] ? claude : claude.includes(account) ? [] : [account]);
  const lists = new Map<string, KeyAccount[]>();
  for (const account of accounts.filter(isKeyAccount)) {
    lists.set(account.key.provider, [...(lists.get(account.key.provider) ?? []), account]);
  }
  return accounts.map((account) => {
    const keys = account.key ? lists.get(account.key.provider)! : [];
    if (!keys.some((key) => key.connection.status !== "disconnected")) {
      return <Fragment key={account.id}>
        <ProviderAccountCard descriptor={account} onChanged={onChanged} />
        {addsClaude && canManage && account === claude.at(-1) && <AddClaudeAccount onAdded={onChanged} />}
      </Fragment>;
    }
    return keys[0] === account
      ? <KeySheet key={account.key!.provider} accounts={[...keys].sort((a, b) => a.key.number - b.key.number)} onChanged={onChanged} /> : null;
  });
}

/** "Anthropic API", without the key's own name. */
const providerName = ({ label, key }: KeyAccount) => label.endsWith(` · ${key.name}`) ? label.slice(0, -key.name.length - 3) : label;

function KeySheet({ accounts, onChanged }: { accounts: KeyAccount[]; onChanged: () => void }) {
  const canManage = useIsAdmin();
  const client = useQueryClient();
  /** A key's id, or "new". */
  const [editing, setEditing] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => { if (editing) form.current?.scrollIntoView({ block: "nearest" }); }, [editing]);

  const name = providerName(accounts[0]);
  const connected = accounts.filter((account) => account.connection.connected);
  const edited = accounts.find((account) => account.id === editing);
  const source = edited ?? connected[0] ?? accounts[0];
  const report = useUsage(null, balanceProviderForAccount(source)).data;
  const taken = new Set(accounts.map((account) => account.key.name.toLowerCase()));
  let number = 1;
  while (taken.has(`account ${number}`)) number++;

  const changed = () => {
    void client.invalidateQueries({ queryKey: ["model-catalog", "endpoints"] });
    void client.invalidateQueries({ queryKey: ["provider-usage"] });
    onChanged();
  };
  const open = (id: string) => { setResult(null); setEditing(id); };

  return (
    <div>
      <Sheet title={name} label={`${name} keys`} aside={<span className="flex items-center gap-2">
        {connected.length} connected
        {canManage && editing !== "new" && <Button type="button" size="sm" className="min-h-9 pointer-coarse:min-h-11" onClick={() => open("new")} aria-label={`Add a key to ${name}`}>+ Add key</Button>}
      </span>}>
        <CreditHeader name="Key" />
        {accounts.map((account) => <KeyRow key={account.id} account={account} providerLabel={name} canManage={canManage}
          onEdit={() => open(account.id)} onChanged={changed} />)}
        {canManage && editing && (
          <div ref={form} className="border-t border-white/10 bg-white/[0.015] p-3">
            <h3 className="mb-2 text-body font-semibold text-white">{edited ? `Edit ${edited.key.name}` : `Add ${name} key`}</h3>
            <ProviderKeyForm key={editing} provider={edited ? report : null} accountKey={edited?.key} focusOnMount
              adding={edited ? undefined : {
                id: source.key.provider, name: `Account ${number}`, tracksCredit: !!report && canSetManualBalance(report),
                keyLabel: source.credential_label, hint: "Your other keys and bots stay as they are.",
              }}
              onCancel={() => setEditing(null)}
              onSaved={({ renamed, name: saved }) => {
                setResult(`${saved} ${edited ? "saved" : "added"}. No bots moved.`);
                setEditing(null);
                if (renamed) changed();
              }} />
          </div>
        )}
      </Sheet>
      {result && <p role="status" className="mt-2 text-label text-emerald-300">{result}</p>}
    </div>
  );
}

function KeyRow({ account, providerLabel, canManage, onEdit, onChanged }: {
  account: KeyAccount; providerLabel: string; canManage: boolean; onEdit: () => void; onChanged: () => void;
}) {
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { connection, health, key } = account;
  const usage = useUsage(null, balanceProviderForAccount(account));
  const report = usage.data;
  const alert = health?.state === "broken" ? "error" as const : health?.state === "warning" ? "warning" as const : null;
  const plan = report?.kind === "subscription_windows" ? bannerQuotas(report)[0] : null;
  const left = !connection.connected ? connection.status === "error" ? "Not working" : "Not connected"
    : plan ? `${Math.round(plan.used_pct!)}% used`
      : report ? report.kind === "subscription_windows" ? "Plan" : report.manual_balance_supported !== false && !report.error ? "Not set" : "Unavailable"
        : usage.loading ? "Checking…" : "Unavailable";

  async function disconnect() {
    if (!(await confirmAction({
      title: `Disconnect ${key.name}?`,
      description: key.number > 1 ? "This key, its balance and its place in the model picker are removed. If a bot still uses it, the key stays listed and that bot stops until you pick another."
        : providerDisconnectEffect(account),
      confirmLabel: "Disconnect",
    }))) return;
    setBusy(true);
    setError(null);
    try {
      const { used_by: usedBy } = await providersApi.disconnect(account.id);
      if (typeof usedBy === "string") setError(`Disconnected, but still used by ${usedBy}. Pick another key there, then disconnect again to remove this one.`);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The key could not be disconnected.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <CreditRow title={key.name} note={endsIn(key.last4)} last4={key.last4} report={report} left={left}
      dot={{ className: statusDot(account), label: connection.connected ? alert ? "Needs attention" : "Connected" : "Not connected" }}
      issue={alert && { tone: alert, text: health?.detail ?? "Key needs attention" }}
      details={<CreditBreakdown report={report} accountKey={key} name={providerLabel}>
        {!alert && <HealthLine health={health} authMethod={connection.auth_method} />}
        {usage.error && !report && <p>{usage.error}</p>}
        {canManage && (replacing
          ? <div className="py-1"><ApiKeyFlow providerId={account.id} credentialLabel={account.credential_label} credentialHelp={account.credential_help} setupUrl={account.setup_url}
              onDone={() => { setReplacing(false); onChanged(); }} onCancel={() => setReplacing(false)} /></div>
          : <div className={rowActions}>
              {(connection.status !== "disconnected" || key.number > 1) && <button type="button" disabled={busy} onClick={() => void disconnect()}
                aria-label={`Disconnect ${key.name}`} className={clsx(rowAction, "mr-auto !text-red-300")}>{connection.status === "disconnected" ? "Remove" : "Disconnect"}</button>}
              <button type="button" disabled={busy} onClick={() => setReplacing(true)} className={rowAction}>{connection.connected ? "Replace key" : "Connect"}</button>
              {connection.connected && <button type="button" onClick={onEdit} aria-label={`Edit ${key.name} details`} className={rowAction}>Edit details</button>}
            </div>)}
        {error && <p role="alert" className="text-red-300">{error}</p>}
      </CreditBreakdown>} />
  );
}

export default function ProviderAccountsPanel({
  vendor,
  only,
  include,
  className,
}: {
  /** Model-catalog vendor key — limits the panel to that vendor's adapters.
   *  Omit to show every registered provider connection. */
  vendor?: string | null;
  /** Explicit adapter-id filter (e.g. just the unhealthy ones). */
  only?: string[];
  /** Predicate filter, e.g. `isModelProviderAccount` on Settings → Models. */
  include?: (descriptor: ProviderDescriptor) => boolean;
  className?: string;
}): ReactElement | null {
  const { providers, loading, error, refresh } = useProviders();
  const wanted = vendor ? adaptersForVendor(vendor) : null;
  const shown = (providers ?? []).filter(
    (p) => (!wanted || adapterWanted(wanted, p.id)) && (!only || only.includes(p.id)) && (!include || include(p)),
  );

  // Vendor-scoped with no matching adapters → nothing to render at all.
  if (wanted && wanted.length === 0) return null;

  return (
    <div className={clsx("space-y-2", className)}>
      {loading && !providers && (
        <div className="flex items-center gap-2 text-caption text-white/40">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading accounts…
        </div>
      )}
      {error && <div className="text-caption text-red-400/80">{error}</div>}
      <ProviderAccountList accounts={shown} addsClaude={!only} onChanged={() => void refresh()} />
      {!loading && !error && shown.length === 0 && (
        <div className="text-caption text-white/35">No connectable providers.</div>
      )}
    </div>
  );
}

/** TASK-3033: add another Claude subscription; it then connects like the first. */
function AddClaudeAccount({ onAdded }: { onAdded: () => void }): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await providersApi.addClaudeAccount();
            onAdded();
          } catch (e) {
            setError(e instanceof Error ? e.message : "Couldn't add the account");
          } finally {
            setBusy(false);
          }
        }}
        className="min-h-9 pointer-coarse:min-h-11"
      >
        {busy ? "Adding…" : "+ Add Claude subscription"}
      </Button>
      {error && <span role="alert" className="text-caption text-red-300">{error}</span>}
    </div>
  );
}
