import { SecretField } from "@/lib/ui/SecretField";
import { useState, type ChangeEvent } from "react";
import { GOOGLE_CLIENT_JSON_MAX_BYTES, parseGoogleClientJson } from "@/lib/auth/googleClientJson";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, EditorDialog, useCloseEditor } from "@/lib/ui";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { OIDC_SETTINGS_KEY, readOidcSettings, saveGoogleSettings, type OidcSettings } from "@/lib/auth/oidcSettings";
import { busyClick } from "@/lib/pressFeedback";

/** One column fits a phone or a narrow split pane; the editor portals out. */
export function GoogleSignInSettings() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: OIDC_SETTINGS_KEY, queryFn: readOidcSettings, retry: false });
  useLiveRefresh(() => { void query.refetch(); }, { windowEvents: ["app:auth-settings-changed"] });
  const [editing, setEditing] = useState<OidcSettings | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const settings = query.data?.kind === "admin" ? query.data.settings : null;
  const configured = settings?.providers.some((p) => p.providerId === "google") ?? false;

  return (
    <section aria-labelledby="google-sign-in-heading" className="space-y-3 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-4">
      <h2 id="google-sign-in-heading" className="text-reading font-semibold text-[var(--text-primary)]">Sign in with Google</h2>
      <p className="text-reading text-[var(--text-secondary)]">Bring your own Google OAuth client. Off until configured; no shared login relay and no Gmail or Drive access.</p>
      {query.isPending ? <p role="status" className="text-reading text-[var(--text-secondary)]">Checking sign-in settings…</p> : null}
      {query.isError ? (
        <div className="space-y-2">
          <p role="alert" className="text-reading text-rose-200">{query.error.message}</p>
          <Button className="min-h-11" variant="secondary" onClick={(event) => busyClick(event, () => query.refetch())}>Retry settings</Button>
        </div>
      ) : null}
      {query.data && !settings ? (
        <p className="text-reading text-[var(--text-secondary)]">
          {query.data.kind === "off"
            ? "Session sign-in is off. Keep your current access; an administrator can configure Google after local sign-in is available."
            : query.data.kind === "forbidden"
              ? "Only an administrator signed in with a local account can configure Google."
              : "Sign in with your local admin account first. The profile picker and bot API keys cannot configure sign-in."}
        </p>
      ) : null}
      {settings ? (
        <>
          <p className="text-reading text-[var(--text-primary)]">{configured ? "Google is configured." : "Google is off."} Local passkey and password recovery stay available.</p>
          <GoogleGuide settings={settings} />
          <Button className="min-h-11" variant="secondary" onClick={() => { setSaved(null); setEditing(settings); }}>Configure Google</Button>
        </>
      ) : null}
      {saved ? <p role="status" className="text-reading text-emerald-200">{saved}</p> : null}
      {editing ? (
        <GoogleEditor settings={editing} onClose={() => setEditing(null)} onSaved={(enabled) => {
          setEditing(null);
          setSaved(enabled ? "Google settings saved. Link your Google account from Settings → You before using it to sign in." : "Google sign-in disabled. Your local sign-in and existing account links are unchanged.");
          void queryClient.invalidateQueries({ queryKey: OIDC_SETTINGS_KEY });
          void queryClient.invalidateQueries({ queryKey: ["auth", "oidc-providers"] });
        }} />
      ) : null}
    </section>
  );
}

function GoogleGuide({ settings }: { settings: OidcSettings }) {
  return (
    <div className="space-y-3 text-reading text-[var(--text-secondary)]">
      <p>Exact authorized redirect URI:</p>
      <code className="block break-all rounded-lg bg-black/20 p-3 text-[var(--text-primary)]">{settings.google.redirectUri}</code>
      {settings.google.error ? <p role="alert" className="text-rose-200">{settings.google.error}</p> : null}
      <ol className="list-decimal space-y-2 pl-6">
        <li>Open <a href="https://console.cloud.google.com/projectselector2/auth/overview" target="_blank" rel="noreferrer" className="underline focus-visible:ring-2 focus-visible:ring-cyan-300">Google Auth Platform</a>. Create a project and give it a name.</li>
        <li>Click <strong>Get started</strong>. Under <strong>Branding</strong>, enter an app name and a user support email.</li>
        <li>Under <strong>Audience</strong>, choose <strong>External</strong> for a personal Gmail account. A Workspace organization can choose <strong>Internal</strong>. Enter a contact email and agree to the terms.</li>
        <li>Click <strong>Create OAuth client</strong>, choose <strong>Web application</strong>, and give the client a name.</li>
        <li>Leave <strong>Authorized JavaScript origins</strong> blank. BawtHub handles Google sign-in on the server. Under <strong>Authorized redirect URIs</strong>, paste the exact URI shown above.</li>
        <li>Click <strong>Create</strong>. In <strong>OAuth client created</strong>, choose <strong>Download JSON</strong>. Google shows the full secret only at creation. Save it now or add a new secret later.</li>
        <li>If Testing blocks an account, go to <strong>Audience → Test users → Add users</strong> and add each account that will sign in. Or choose <strong>Publish app</strong>. BawtHub only requests <code>openid profile email</code>; those scopes don&apos;t require Google verification.</li>
        <li>Here, open <strong>Configure Google → Upload client JSON</strong>, select the downloaded file, and save. Delete the download afterward. You can also enter the client ID and secret manually.</li>
        <li>While signed in locally, open <strong>Settings → You</strong> and choose <strong>Link Google</strong>. Then sign out and use <strong>Sign in with Google</strong>. New Google identities cannot create accounts.</li>
      </ol>
      <p>Use HTTPS and a hostname on a public domain, not .local, .internal, or a raw IP. Localhost is exempt. A LAN-only hostname on your own domain works with split DNS. Your browser handles the redirect, so Google doesn&apos;t need to reach your BawtHub server.</p>
      <p>Keep a local passkey or password. A linked Google account can use a different verified email without replacing your local profile. Configuring Google does not enforce sessions or change production activation.</p>
    </div>
  );
}

function GoogleEditor({ settings, onClose, onSaved }: { settings: OidcSettings; onClose: () => void; onSaved: (enabled: boolean) => void }) {
  const existing = settings.providers.find((p) => p.providerId === "google");
  const [enabled, setEnabled] = useState(Boolean(existing));
  const [clientId, setClientId] = useState(existing?.clientId ?? "");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [imported, setImported] = useState<{ redirectMatches: boolean } | null>(null);
  const invalid = enabled && (Boolean(settings.google.error) || !clientId.trim() || (!existing && !secret));
  const close = useCloseEditor(!!secret || clientId !== (existing?.clientId ?? "") || enabled !== Boolean(existing), onClose);
  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || busy || reading) return;
    setFileError(null);
    if (file.size > GOOGLE_CLIENT_JSON_MAX_BYTES) {
      setFileError("This file is too large. Choose the client JSON downloaded from Google Cloud.");
      return;
    }
    setReading(true);
    try {
      const parsed = parseGoogleClientJson(await file.text(), settings.google.redirectUri);
      if (!parsed.ok) {
        setFileError(parsed.message);
        return;
      }
      setClientId(parsed.clientId);
      setSecret(parsed.secret);
      setImported({ redirectMatches: parsed.redirectMatches });
      setEnabled(true);
    } catch {
      setFileError("Couldn't read this file. Try again or enter the client ID and secret manually.");
    } finally {
      setReading(false);
    }
  };
  const save = async () => {
    if (busy || reading || invalid) return;
    setBusy(true);
    setError(null);
    try {
      await saveGoogleSettings(settings, enabled, clientId, secret);
      setSecret("");
      onSaved(enabled);
    } catch (problem) {
      setSecret("");
      setError(problem instanceof Error ? problem.message : "Couldn't save Google settings.");
    } finally { setBusy(false); }
  };
  return (
    <EditorDialog label="Configure Google sign-in" size="form" onClose={close} closeDisabled={busy}
      header={<h2 className="text-reading font-semibold">Configure Google sign-in</h2>}
      footer={<>
        {error ? <p role="alert" className="w-full text-reading text-rose-200">{error}</p> : null}
        <Button className="min-h-11" variant="secondary" disabled={busy} onClick={close}>Cancel</Button>
        <Button className="min-h-11" disabled={busy || reading || invalid} onClick={() => void save()}>{busy ? "Saving…" : "Save Google settings"}</Button>
      </>}>
      <div className="space-y-4 text-reading text-[var(--text-primary)]">
        <div className="space-y-2">
          <label htmlFor="google-client-json" className="block font-medium">Upload client JSON</label>
          <p id="google-client-json-help" className="text-[var(--text-secondary)]">Choose Google&apos;s Web application JSON file. It stays in this browser; nothing is sent until you save.</p>
          <input id="google-client-json" type="file" accept=".json,application/json" aria-describedby="google-client-json-help" disabled={busy || reading}
            onChange={(event) => void upload(event)} className="block min-h-11 w-full min-w-0 rounded-lg border border-[var(--border-default)] p-1 text-base file:mr-2 file:min-h-11 file:rounded-md file:border-0 file:bg-[var(--surface-3)] file:px-3 file:text-[var(--text-primary)] focus-visible:ring-2 focus-visible:ring-cyan-300" />
          {reading ? <p role="status">Reading client JSON…</p> : null}
          {fileError ? <p role="alert" className="text-rose-200">{fileError}</p> : null}
          {imported?.redirectMatches && !fileError ? <p role="status">Client details filled in. Save to apply them.</p> : null}
          {imported && !imported.redirectMatches && settings.google.redirectUri ? (
            <p role="alert" className="break-words rounded-lg border border-amber-400/40 p-3 text-amber-200">
              Google won&apos;t send you back here. Add <code className="break-all">{settings.google.redirectUri}</code> under Authorized redirect URIs in Google Cloud, then try again.
            </p>
          ) : null}
        </div>
        <label className="flex min-h-11 items-center gap-3"><input type="checkbox" checked={enabled} disabled={busy || reading} onChange={(e) => setEnabled(e.target.checked)} className="h-5 w-5" />Enable Google sign-in</label>
        <p className="text-[var(--text-secondary)]">Disabling Google keeps existing account links and local recovery. Other OIDC providers are unchanged.</p>
        {enabled ? <>
          <label className="block space-y-2" htmlFor="google-client-id"><span>Client ID *</span>
            <input id="google-client-id" autoComplete="off" required value={clientId} disabled={busy || reading} onChange={(e) => setClientId(e.target.value)} className="min-h-11 w-full rounded-lg border border-white/20 bg-black/20 px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300" />
          </label>
          <label className="block space-y-2" htmlFor="google-client-secret"><span>Client secret{existing ? " (leave blank to keep stored secret)" : " *"}</span>
            <SecretField id="google-client-secret" required={!existing} value={secret} disabled={busy || reading} onChange={(e) => setSecret(e.target.value)} className="min-h-11 w-full rounded-lg border border-white/20 bg-black/20 px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300" />
          </label>
          <p className="break-all text-[var(--text-secondary)]">Redirect URI: {settings.google.redirectUri}</p>
          {settings.google.error ? <p role="alert" className="text-rose-200">{settings.google.error}</p> : null}
        </> : null}
      </div>
    </EditorDialog>
  );
}
