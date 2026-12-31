import { SecretField } from "@/lib/ui/SecretField";
import { confirmAction } from "@/lib/ui/confirmAction";
import { useSaveSection } from "@/lib/ui/SaveBar";
import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { CALLBACK_BASE, integrationsApi, type IntegrationDescriptor } from "./api";

const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-cyan-300/25 bg-cyan-300/10 px-4 text-body font-medium text-cyan-100 hover:bg-cyan-300/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-40";
const input = "min-h-11 w-full min-w-0 rounded-lg border border-white/15 bg-white/5 px-3 text-reading text-white/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";

/** Browser-OAuth integrations (YouTube; Keep's retained path, though Keep itself uses Workspace delegation). */
export default function IntegrationCard({ item, returnTo, onChanged }: { item: IntegrationDescriptor; returnTo: string; onChanged: () => Promise<void> }) {
  const keep = item.id === "google-keep";
  const callback = window.location.origin + `${CALLBACK_BASE}/${item.id}/callback`;
  const [editing, setEditing] = useState(!item.configured);
  const [clientId, setClientId] = useState(item.client.client_id);
  const [secret, setSecret] = useState("");
  const [redirect, setRedirect] = useState(item.client.redirect_uri || callback);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savedRedirect = item.client.redirect_uri || callback;
  const reset = () => { setClientId(item.client.client_id); setSecret(""); setRedirect(savedRedirect); };
  useSaveSection({ dirty: editing && (clientId !== item.client.client_id || !!secret || redirect !== savedRedirect), discard: reset });
  const connect = async () => {
    setBusy(true); setError(null);
    try {
      const result = await integrationsApi.connect(item.id, returnTo);
      const url = new URL(result.authorization_url);
      if (url.origin !== "https://accounts.google.com") throw new Error("Unexpected authorization destination.");
      window.location.assign(url.href);
    } catch (e) { setError(e instanceof Error ? e.message : "Connection failed."); setBusy(false); }
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError(null);
    try {
      await integrationsApi.configure(item.id, { client_id: clientId.trim(), ...(secret ? { client_secret: secret } : {}), redirect_uri: redirect.trim() });
      setSecret(""); setEditing(false); await onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : "Configuration failed."); }
    finally { setBusy(false); }
  };
  const disconnect = async () => {
    if (!(await confirmAction({
      title: `Disconnect ${item.label}?`,
      description: `Stored account tokens will be removed. ${keep ? "Notes stay untouched." : "Nothing on the account is changed."} Google access can also be revoked in your Google account.`,
      confirmLabel: "Disconnect",
    }))) return;
    setBusy(true); setError(null);
    try { await integrationsApi.disconnect(item.id); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Disconnect failed."); }
    finally { setBusy(false); }
  };
  return <article className="min-w-0 space-y-4 rounded-xl border border-white/10 bg-white/[0.02] p-4">
    <div><h3 className="font-semibold text-white/90">{item.label}</h3><p className="mt-1 break-words text-body text-white/60">{item.connection.connected ? `Connected · ${item.connection.account}` : "Not connected"}</p></div>
    <p className="text-body leading-6 text-white/60">{item.requirements}</p>
    {item.reauthorization_required && <p role="status" className="text-body leading-6 text-amber-200">Your saved connection has older permissions. Reconnect to grant {keep ? "read/write Keep" : `the ${item.label}`} access.</p>}
    {item.has_unverified_credentials && <p role="status" className="text-body leading-6 text-amber-200">Google credentials are retained encrypted for recovery, but this attempt has not completed {item.label} verification. Disconnect removes them.</p>}
    <p className="text-body leading-6 text-amber-200">{item.limitations}</p>
    {!keep && !item.connection.connected && (item.setup_steps?.length ?? 0) > 0 && <div className="min-w-0 space-y-2 rounded-lg border border-white/10 p-3 text-body leading-6 text-white/75">
      <p className="font-medium text-white/90">Before Continue with Google</p>
      <ol className="list-decimal space-y-2 pl-5">{item.setup_steps!.map((step) => <li key={step}>{step}</li>)}</ol>
      <p>Callback URL: <code className="block break-all select-all">{item.client.redirect_uri || callback}</code></p>
      <a className="inline-flex min-h-11 items-center gap-2 text-cyan-200 underline" href={item.setup_url} target="_blank" rel="noreferrer">{item.label} API setup guide<ExternalLink className="h-4 w-4" /></a>
    </div>}
    {keep && <div className="min-w-0 space-y-2 rounded-lg border border-white/10 p-3 text-body leading-6 text-white/75">
      <p className="font-medium text-white/90">Before Continue with Google</p>
      <ol className="list-decimal space-y-2 pl-5">
        <li>Enable Google Keep API in the Cloud project containing this OAuth client.</li>
        <li>In Workspace Admin, open Security → Access and data control → API controls → Manage domain-wide delegation → Add new. This is not the Configured apps list.</li>
        <li>Use this saved client ID: <code className="block break-all select-all">{item.client.client_id || "Save your OAuth configuration first."}</code></li>
        <li>Authorize these exact comma-separated scopes: <code className="block break-all select-all">{item.admin_scopes?.join(",") || "Reload the integration catalog after the backend update."}</code></li>
      </ol>
      <p>Keep permission is read/write, including permanent deletion of notes. OpenID and email verify which account you connect. Setup only reads one note to verify access; it does not change your notes. Admin approval may take up to 24 hours to propagate.</p>
      <a className="inline-flex min-h-11 items-center gap-2 text-cyan-200 underline" href={item.setup_url} target="_blank" rel="noreferrer">Google Keep API setup requirements<ExternalLink className="h-4 w-4" /></a>
    </div>}
    {editing && <form onSubmit={(event) => void save(event)} className="space-y-3">
      <p className="text-body leading-6 text-white/75">One-time application setup: enter a Google Web application OAuth client. Register the exact callback URL below in Google Cloud. Account authorization follows after saving.</p>
      <label className="block space-y-1 text-body text-white/75"><span>OAuth client ID</span><input className={input} value={clientId} onChange={(e) => setClientId(e.target.value)} required autoComplete="off" /></label>
      <label className="block space-y-1 text-body text-white/75"><span>Client secret {item.client.has_client_secret ? "(leave blank to keep stored secret)" : ""}</span><SecretField className={input} value={secret} onChange={(e) => setSecret(e.target.value)} required={!item.client.has_client_secret} /></label>
      <label className="block space-y-1 text-body text-white/75"><span>Authorized redirect URI</span><input type="url" className={input} value={redirect} onChange={(e) => setRedirect(e.target.value)} required /></label>
      <p className="break-all text-body text-white/60">Requested {keep ? "Keep" : item.label} permissions: {item.scopes?.join(", ")}</p>
      <div className="flex flex-wrap gap-2"><button type="submit" className={button} disabled={busy}>{busy ? "Saving…" : "Save OAuth configuration"}</button>{item.configured && <button type="button" className={button} disabled={busy} onClick={() => { reset(); setError(null); setEditing(false); }}>Cancel</button>}</div>
    </form>}
    {!editing && <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={busy} onClick={() => void connect()}>{busy ? "Working…" : item.connection.connected ? `Reconnect ${keep ? "Google Keep" : item.label}` : "Continue with Google"}</button>
      <button type="button" className={button} disabled={busy} onClick={() => setEditing(true)}>Configure</button>
      {(item.connection.connected || item.has_unverified_credentials) && <button type="button" className={button} disabled={busy} onClick={() => void disconnect()}>Disconnect</button>}
    </div>}
    {error && <p role="alert" className="text-body leading-6 text-red-200">{error}</p>}
  </article>;
}
