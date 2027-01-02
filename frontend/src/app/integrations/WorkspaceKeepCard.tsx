import { useState } from "react";
import { ChevronDown, ExternalLink, ShieldCheck } from "lucide-react";
import { Button, Input, Textarea, Notice, useSaveSection } from "@/lib/ui";
import { integrationsApi, type IntegrationDescriptor } from "./api";

const code = "mt-1 block select-all break-all rounded-lg border border-white/[0.07] bg-black/15 px-2.5 py-2 font-mono text-caption text-white/70";
const field = "grid gap-1 text-caption uppercase tracking-[0.12em] text-[var(--text-muted)]";
const section = "text-caption font-medium uppercase tracking-[0.14em] text-white/35";

/** Product wording for a delegated Workspace connection. Keep is the default. */
export type WorkspaceProduct = { name: string; api: string; guideUrl: string; showDisconnect?: boolean };
const KEEP: WorkspaceProduct = { name: "Keep", api: "Google Keep API", guideUrl: "https://developers.google.com/workspace/keep/api/guides/java" };
const SOURCE_NAMES: Record<string, string> = { "google-keep": "Google Keep" };

/** Delegated service-account setup, verify, replace, disconnect (Keep, and Tasks on Workspace). */
export default function WorkspaceKeepCard({ item, onChanged, product = KEEP }: { item: IntegrationDescriptor; onChanged: () => Promise<void>; product?: WorkspaceProduct }) {
  const configured = !!item.workspace?.configured;
  const connected = item.connection.connected;
  const sources = item.workspace_sources ?? [];
  const [savedSubject, setSavedSubject] = useState(item.workspace?.subject || "");
  const [subject, setSubject] = useState(savedSubject);
  const [key, setKey] = useState("");
  // Reusing another integration's saved key keeps the private key off the browser.
  const [copyFrom, setCopyFrom] = useState<string | null>(sources[0] ?? null);
  const [editing, setEditing] = useState(!configured);
  const [busy, setBusy] = useState<"save" | "verify" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const reset = () => { setSubject(savedSubject); setKey(""); setCopyFrom(sources[0] ?? null); };
  useSaveSection({ dirty: editing && (subject !== savedSubject || !!key || copyFrom !== (sources[0] ?? null)), discard: reset });

  const perform = async (kind: NonNullable<typeof busy>, fn: () => Promise<unknown>, success: string) => {
    setBusy(kind); setError(null); setNotice(null);
    try { await fn(); setNotice(success); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Integration request failed."); }
    finally { setBusy(null); }
  };
  const save = (event: React.FormEvent) => {
    event.preventDefault();
    void perform("save", async () => {
      await integrationsApi.configureWorkspace(item.id, copyFrom
        ? { subject: subject.trim(), copy_from: copyFrom }
        : { subject: subject.trim(), service_account_json: key });
      setSavedSubject(subject.trim()); setSubject(subject.trim()); setKey(""); setEditing(false);
    }, "Key saved encrypted. Finish delegation in Workspace Admin, then verify.");
  };

  // The answer shows beside the button that was pressed.
  const answer = (notice || error) && <Notice tone={error ? "error" : "success"} size="sm" live>{error || notice}</Notice>;
  const place = error && confirming ? "danger" : editing ? "form" : configured ? "account" : "top";

  return <div className="space-y-6">
    {place === "top" && answer}

    {configured && !editing && <section className="space-y-3">
      <h3 className={section}>Account</h3>
      <dl className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-white/[0.025] text-caption">
        {[["Acts as", item.workspace?.subject], ["Service account", item.workspace?.client_email], ["Project", item.workspace?.project_id],
          ["Status", connected ? "Verified" : "Not verified yet"]].map(([k, v]) => <div key={k} className="grid min-h-11 grid-cols-[120px_minmax(0,1fr)] items-center gap-3 px-3 py-2">
          <dt className="text-white/40">{k}</dt><dd className="break-all text-white/85">{v || "—"}</dd></div>)}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="md" loading={busy === "verify"} disabled={!!busy}
          onClick={() => void perform("verify", () => integrationsApi.verifyWorkspace(item.id), `${product.name} access verified.`)}>
          <ShieldCheck className="h-3.5 w-3.5" />{connected ? "Re-check access" : `Verify ${product.name} access`}
        </Button>
        <Button variant="secondary" size="md" disabled={!!busy} onClick={() => setEditing(true)}>Replace key</Button>
      </div>
      {place === "account" && answer}
    </section>}

    {editing && <form onSubmit={save} className="space-y-3">
      <h3 className={section}>{configured ? "Replace credentials" : "Credentials"}</h3>
      <label className={field}>Workspace user email<Input type="email" required value={subject} onChange={(e) => setSubject(e.target.value)} autoComplete="off" className="text-reading normal-case tracking-normal sm:text-body" /></label>
      {sources.length > 0 && <fieldset className="grid gap-1.5">
        <legend className={field}>Service-account key</legend>
        {sources.map((s) => <label key={s} className="flex min-h-11 items-center gap-2 text-body text-white/80">
          <input type="radio" name="workspace-key" checked={copyFrom === s} onChange={() => setCopyFrom(s)} />Use the key saved for {SOURCE_NAMES[s] ?? s}</label>)}
        <label className="flex min-h-11 items-center gap-2 text-body text-white/80">
          <input type="radio" name="workspace-key" checked={copyFrom === null} onChange={() => setCopyFrom(null)} />Paste a different key</label>
      </fieldset>}
      {copyFrom === null && <label className={field}>Service-account JSON key<Textarea required value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} rows={6} className="font-mono text-caption normal-case tracking-normal" /></label>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" size="lg" loading={busy === "save"} disabled={!!busy}>Save Workspace configuration</Button>
        {configured && <Button type="button" variant="secondary" size="lg" disabled={!!busy} onClick={() => { reset(); setError(null); setEditing(false); }}>Cancel</Button>}
      </div>
      {place === "form" && answer}
    </form>}

    <details open={!connected} className="group rounded-xl border border-white/[0.08] bg-white/[0.025]">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 text-caption font-medium text-[var(--text-primary)] [&::-webkit-details-marker]:hidden">Setup guide<ChevronDown className="h-4 w-4 text-white/35 transition group-open:rotate-180" /></summary>
      <div className="space-y-3 border-t border-white/[0.08] p-3 text-caption leading-relaxed text-white/60">
        <p>Workspace domains only. Uses a delegated service account, not personal Gmail or a browser consent redirect.</p>
        <ol className="list-decimal space-y-2.5 pl-4">
          <li>In Google Cloud, enable the <strong className="text-white/85">{product.api}</strong> in your project.</li>
          <li>IAM &amp; Admin → Service Accounts → create <code>bawthub-keep</code> (no IAM roles needed), then download a JSON key from its Keys tab.</li>
          <li>Save that key above. It’s encrypted in BawtHub’s database and never shown again. Do not paste it into chat.</li>
          <li>Workspace Admin → Security → API controls → Manage domain-wide delegation → Add new, using the service account’s numeric client ID:
            <code className={code}>{item.workspace?.client_id || "Save the key to show its client ID."}</code>
            <span className="mt-2 block">Scope:</span><code className={code}>{item.workspace_admin_scopes?.join(",") || "https://www.googleapis.com/auth/keep"}</code></li>
          <li>Verify. It makes one read-only request. Delegation can take up to 24 hours to propagate.</li>
        </ol>
        <a href={product.guideUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1.5 text-cyan-200/80 hover:text-cyan-100">Google’s Workspace setup guide<ExternalLink className="h-3 w-3" /></a>
      </div>
    </details>

    <Notice tone="warning" size="sm">
      This key can impersonate any user in your domain within the {product.name} scope. BawtHub only uses the account above, but that doesn’t narrow the key’s domain-wide authority.
    </Notice>

    {product.showDisconnect !== false && (configured || connected || item.has_unverified_credentials) && <section className="space-y-2 border-t border-white/[0.08] pt-4">
      <h3 className={section}>Danger zone</h3>
      {confirming
        ? <div className="flex flex-col gap-2 rounded-xl border border-red-400/25 bg-red-500/[0.07] p-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-caption text-red-100">Remove the stored key and tokens? Your {product.name} data and the Google service account stay unchanged.</p>
          <div className="flex gap-2"><Button variant="secondary" size="md" disabled={!!busy} onClick={() => { setConfirming(false); setError(null); }}>Cancel</Button>
            <Button variant="danger" size="md" loading={busy === "disconnect"} disabled={!!busy} onClick={() => void perform("disconnect", async () => { await integrationsApi.disconnect(item.id); setEditing(true); setConfirming(false); }, `${product.name} credentials removed.`)}>Disconnect</Button></div>
        </div>
        : <Button variant="danger" size="md" disabled={!!busy} onClick={() => { setError(null); setConfirming(true); }}>Disconnect Google {product.name}</Button>}
      {place === "danger" && answer}
    </section>}
  </div>;
}
