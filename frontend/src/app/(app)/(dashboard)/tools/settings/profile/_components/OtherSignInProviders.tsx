import { SecretField } from "@/lib/ui/SecretField";
import { useState } from "react";
import { Plus } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, EditorDialog, useCloseEditor } from "@/lib/ui";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { OIDC_SETTINGS_KEY, providerIdFor, providerRedirectUri, readOidcSettings, removeProvider, saveProvider, type OidcProviderConfig, type OidcSettings } from "@/lib/auth/oidcSettings";

const FIELD = "min-h-11 w-full rounded-lg border border-white/20 bg-black/20 px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300";

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** Google has its own guided section above; these are the owner's own identity servers. */
export function OtherSignInProviders() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: OIDC_SETTINGS_KEY, queryFn: readOidcSettings, retry: false });
  useLiveRefresh(() => { void query.refetch(); }, { windowEvents: ["app:auth-settings-changed"] });
  const [editing, setEditing] = useState<{ settings: OidcSettings; provider: OidcProviderConfig | null } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const settings = query.data?.kind === "admin" ? query.data.settings : null;
  // Loading, errors and "admins only" are already said by the Google section on the same query.
  if (!settings) return null;
  const providers = settings.providers.filter((provider) => provider.providerId !== "google");
  const open = (provider: OidcProviderConfig | null) => { setSaved(null); setEditing({ settings, provider }); };

  return (
    <section aria-labelledby="other-providers-heading" className="space-y-3 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-4">
      <h2 id="other-providers-heading" className="text-reading font-semibold text-[var(--text-primary)]">Other sign-in providers</h2>
      <p className="text-reading text-[var(--text-secondary)]">Sign in through your own identity server (Authelia, Authentik, Keycloak and others). Google is set up above.</p>
      {providers.map((provider) => (
        <div key={provider.providerId} className="flex min-w-0 items-center gap-3 rounded-xl border border-white/10 px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="break-words text-reading text-[var(--text-primary)]">{provider.displayName}</p>
            <p className="text-body text-[var(--text-secondary)] [overflow-wrap:anywhere]">
              {hostOf(provider.discoveryUrl)} · client {provider.clientId}{provider.autoRedirect ? " · opens straight away" : ""}
            </p>
          </div>
          <Button className="min-h-11 shrink-0" aria-label={`Edit ${provider.displayName}`} onClick={() => open(provider)}>Edit</Button>
        </div>
      ))}
      <Button className="min-h-11" onClick={() => open(null)}><Plus aria-hidden className="h-4 w-4" /> Add provider</Button>
      {saved ? <p role="status" className="text-reading text-emerald-200">{saved}</p> : null}
      {editing ? <ProviderEditor {...editing} onClose={() => setEditing(null)} onSaved={(message) => {
        setEditing(null);
        setSaved(message);
        void queryClient.invalidateQueries({ queryKey: OIDC_SETTINGS_KEY });
        void queryClient.invalidateQueries({ queryKey: ["auth", "oidc-providers"] });
      }} /> : null}
    </section>
  );
}

function ProviderEditor({ settings, provider, onClose, onSaved }: {
  settings: OidcSettings; provider: OidcProviderConfig | null; onClose: () => void; onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(provider?.displayName ?? "");
  const [discoveryUrl, setDiscoveryUrl] = useState(provider?.discoveryUrl ?? "");
  const [clientId, setClientId] = useState(provider?.clientId ?? "");
  const [secret, setSecret] = useState("");
  const [autoRedirect, setAutoRedirect] = useState(provider?.autoRedirect ?? false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The ID is part of the redirect URI registered with the provider, so it never changes afterwards.
  const providerId = provider?.providerId ?? providerIdFor(name, settings.providers.map((row) => row.providerId));
  const invalid = !name.trim() || !discoveryUrl.trim() || !clientId.trim() || (!provider && !secret);
  const close = useCloseEditor(name !== (provider?.displayName ?? "") || discoveryUrl !== (provider?.discoveryUrl ?? "")
    || clientId !== (provider?.clientId ?? "") || !!secret || autoRedirect !== (provider?.autoRedirect ?? false), onClose);
  const title = provider ? `Edit ${provider.displayName}` : "Add sign-in provider";

  const run = async (work: () => Promise<void>, message: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onSaved(message);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Couldn't save the provider.");
      setBusy(false);
    }
  };
  const save = () => run(() => saveProvider(settings, {
    providerId, displayName: name.trim(), discoveryUrl: discoveryUrl.trim(), clientId: clientId.trim(), ...(autoRedirect ? { autoRedirect: true } : {}),
  }, secret), provider ? `${name.trim()} saved.` : `${name.trim()} added. Link your account under Passkeys on this page before using it to sign in.`);

  return (
    <EditorDialog label={title} size="form" onClose={close} closeDisabled={busy}
      header={<h2 className="text-reading font-semibold">{title}</h2>}
      footer={<>
        {error ? <p role="alert" className="w-full text-reading text-rose-200">{error}</p> : null}
        <Button className="min-h-11" disabled={busy} onClick={close}>Cancel</Button>
        <Button className="min-h-11" variant="primary" disabled={busy || invalid} onClick={() => void save()}>{busy ? "Saving…" : "Save provider"}</Button>
      </>}>
      <div className="space-y-4 text-reading text-[var(--text-primary)]">
        <label className="block space-y-2"><span>Name shown on the button</span>
          <input className={FIELD} value={name} maxLength={80} disabled={busy} autoComplete="off" placeholder="Authelia" onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="block space-y-2"><span>Discovery URL</span>
          <input className={FIELD} type="url" value={discoveryUrl} disabled={busy} autoComplete="off" placeholder="https://auth.example.com/.well-known/openid-configuration" onChange={(event) => setDiscoveryUrl(event.target.value)} />
        </label>
        <label className="block space-y-2"><span>Client ID</span>
          <input className={FIELD} value={clientId} maxLength={256} disabled={busy} autoComplete="off" onChange={(event) => setClientId(event.target.value)} />
        </label>
        <label className="block space-y-2"><span>Client secret{provider ? " (leave blank to keep the saved one)" : ""}</span>
          <SecretField className={FIELD} value={secret} disabled={busy} onChange={(event) => setSecret(event.target.value)} />
        </label>
        <div className="space-y-2">
          <p>Redirect URI to paste into the provider</p>
          <code className="block break-all rounded-lg bg-black/20 p-3">{providerId ? providerRedirectUri(settings, providerId) : "Enter a name first"}</code>
        </div>
        <label className="flex min-h-11 items-start gap-3 py-2">
          <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={autoRedirect} disabled={busy} onChange={(event) => setAutoRedirect(event.target.checked)} />
          <span>Send people straight there
            <span className="block text-body text-[var(--text-secondary)]">Skips the BawtHub sign-in screen. It still shows after signing out, if the provider fails, or when the home network list is offered. One provider at a time.</span>
          </span>
        </label>
        {provider ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-4">
            {confirming ? <>
              <p className="w-full">Remove {provider.displayName}? People can no longer sign in with it. Their accounts stay.</p>
              <Button className="min-h-11" variant="danger" disabled={busy} onClick={() => void run(() => removeProvider(settings, provider.providerId), `${provider.displayName} removed.`)}>Remove</Button>
              <Button className="min-h-11" disabled={busy} onClick={() => setConfirming(false)}>Keep it</Button>
            </> : <Button className="min-h-11" variant="danger" disabled={busy} onClick={() => setConfirming(true)}>Remove provider</Button>}
          </div>
        ) : null}
      </div>
    </EditorDialog>
  );
}
