import { useState } from "react";
import { Button, Input } from "@/lib/ui";
import AnnouncementSpeakers, { useAnnouncementSpeakers } from "./AnnouncementSpeakers";
import { integrationsApi, integrationTests, type CredentialField, type IntegrationDescriptor } from "./api";

const fieldClass = "grid gap-1 text-caption uppercase tracking-[0.12em] text-[var(--text-muted)]";
const section = "text-caption font-medium uppercase tracking-[0.14em] text-white/35";
const inputClass = "text-reading normal-case tracking-normal sm:text-body";

function initialValues(fields: CredentialField[]): Record<string, string> {
  return Object.fromEntries(fields.map((f) => [f.name, f.kind === "secret" ? "" : f.value]));
}

/**
 * Connection panel for integrations configured by entering a URL and key
 * (Unraid, object storage, Azure Speech, Home Assistant). Values are saved
 * encrypted by llm-bawt. Secrets are write-only: a stored one shows as "Saved",
 * and leaving its box blank keeps it.
 */
export default function CredentialIntegrationCard({ item, onChanged }: { item: IntegrationDescriptor; onChanged: () => Promise<void> }) {
  const fields = item.fields ?? [];
  const [values, setValues] = useState(() => initialValues(fields));
  const [busy, setBusy] = useState<"save" | "test" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [tested, setTested] = useState<{ ok: boolean; message: string } | null>(null);
  const oneOf = item.requires_one_of ?? [];
  const check = integrationTests[item.id];
  // Test reads the saved connection, so unsaved edits are saved first.
  const credentialsDirty = JSON.stringify(values) !== JSON.stringify(initialValues(fields));
  const savedUrl = initialValues(fields).url;
  const readdressed = values.url !== savedUrl;
  const homeAssistant = item.id === "home-assistant";
  const speakers = useAnnouncementSpeakers(
    homeAssistant && item.configured && !item.managed_elsewhere ? savedUrl : null);
  const dirty = credentialsDirty || speakers.dirty;

  if (item.managed_elsewhere) {
    return <p role="status" className="rounded-xl border border-amber-300/20 bg-amber-400/5 p-3 text-caption leading-relaxed text-amber-100">
      {item.label} already has a saved connection that was set up another way. It can&apos;t be edited or removed from this form.
    </p>;
  }

  const perform = async (kind: NonNullable<typeof busy>, fn: () => Promise<unknown>, success: string) => {
    setBusy(kind); setError(null); setNotice(null); setTested(null);
    try { await fn(); setNotice(success); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Integration request failed."); }
    finally { setBusy(null); }
  };

  /** Saves what changed; false when only the speakers failed, which their field explains. */
  const saveChanges = async (): Promise<boolean> => {
    if (credentialsDirty || !speakers.dirty) {
      const saved = await integrationsApi.configureCredentials(item.id, values);
      setValues(initialValues(saved.fields ?? fields));
      setNotice("Saved encrypted.");
    }
    // Speakers picked for one home are never saved for another; its own list loads next.
    if (readdressed) return true;
    if (speakers.dirty) return speakers.save();
    if (credentialsDirty) await speakers.load();
    return true;
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("save"); setError(null); setNotice(null); setTested(null);
    try { await saveChanges(); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Integration request failed."); }
    finally { setBusy(null); }
  };

  const runTest = async () => {
    setBusy("test"); setError(null); setNotice(null); setTested(null);
    try {
      if (dirty) {
        const saved = await saveChanges();
        await onChanged();
        if (!saved) return;
      }
      if (homeAssistant) {
        // One lookup fills the speaker list and answers the test; a failure shows there.
        const answered = await speakers.load(!readdressed && !!speakers.list);
        if (answered) setTested({ ok: true, message: "Working: Home Assistant answered." });
      } else if (check) setTested(await check());
    }
    catch (e) { setTested({ ok: false, message: e instanceof Error ? e.message : "Test failed." }); }
    finally { setBusy(null); }
  };

  return <div className="space-y-6">
    {(notice || error) && <p role={error ? "alert" : "status"} className={error ? "rounded-xl border border-red-300/20 bg-red-400/5 p-3 text-caption leading-relaxed text-red-200" : "text-caption text-emerald-200"}>{error || notice}</p>}

    <form onSubmit={(event) => void save(event)} className="space-y-3">
      <h3 className={section}>Credentials</h3>
      {fields.map((f) => {
        const stored = f.kind === "secret" && f.set;
        // A stored secret may be left blank to keep it.
        const required = f.required && !stored;
        return <label key={f.name} className={fieldClass}>
          <span>{f.label}{f.required ? "" : " (optional)"}{stored ? <span className="ml-2 normal-case tracking-normal text-emerald-200/80">Saved</span> : null}</span>
          <Input
            type={f.kind === "secret" ? "password" : f.kind === "url" ? "url" : "text"}
            name={f.name}
            required={required}
            value={values[f.name] ?? ""}
            placeholder={stored ? "Leave blank to keep the saved value" : f.placeholder}
            onChange={(e) => { setTested(null); setValues((v) => ({ ...v, [f.name]: e.target.value })); }}
            autoComplete={f.kind === "secret" ? "new-password" : "off"}
            spellCheck={false}
            className={inputClass}
          />
        </label>;
      })}
      {oneOf.length > 1 && <p className="text-caption text-white/45">Fill in at least one of: {oneOf.map((n) => fields.find((f) => f.name === n)?.label ?? n).join(" or ")}.</p>}
      <p className="text-caption leading-relaxed text-white/45">Keys are encrypted in the database and never shown again.</p>
      {homeAssistant && item.configured && <AnnouncementSpeakers state={speakers} disabled={!!busy} readdressed={readdressed} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" size="lg" loading={busy === "save"} disabled={!!busy}>{item.configured ? "Save changes" : "Save"}</Button>
        {(check || homeAssistant) && <Button type="button" variant="secondary" size="lg" loading={busy === "test"} disabled={!!busy} onClick={() => void runTest()}>{`${dirty ? "Save and test" : "Test"}${homeAssistant ? " connection" : ""}`}</Button>}
      </div>
      {tested && <p role="status" className={tested.ok
        ? "rounded-xl border border-emerald-300/20 bg-emerald-400/5 p-3 text-caption leading-relaxed text-emerald-100"
        : "rounded-xl border border-amber-300/20 bg-amber-400/5 p-3 text-caption leading-relaxed text-amber-100"}>{tested.message}</p>}
    </form>

    {item.configured && <section className="space-y-2 border-t border-white/[0.08] pt-4">
      <h3 className={section}>Danger zone</h3>
      {confirming
        ? <div className="flex flex-col gap-2 rounded-xl border border-red-400/25 bg-red-500/[0.07] p-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-caption text-red-100">Remove the saved {item.label} settings and keys?</p>
          <div className="flex gap-2"><Button variant="ghost" size="md" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="danger" size="md" loading={busy === "disconnect"} onClick={() => void perform("disconnect", async () => {
              await integrationsApi.disconnect(item.id); setValues(initialValues(fields.map((f) => f.kind === "secret" ? { ...f, set: false } : { ...f, value: "" }))); setConfirming(false);
            }, `${item.label} settings removed.`)}>Remove</Button></div>
        </div>
        : <Button variant="danger" size="md" disabled={!!busy} onClick={() => setConfirming(true)}>Remove {item.label}</Button>}
    </section>}
  </div>;
}
