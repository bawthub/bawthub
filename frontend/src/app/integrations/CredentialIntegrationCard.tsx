import { useState } from "react";
import { Button, Input, Notice, useSaveSection } from "@/lib/ui";
import AnnouncementSpeakers, { useAnnouncementSpeakers } from "./AnnouncementSpeakers";
import CalendarLinkSteps from "./CalendarLinkSteps";
import { integrationsApi, integrationTests, type CredentialField, type IntegrationDescriptor } from "./api";

const fieldClass = "grid gap-1 text-caption uppercase tracking-[0.12em] text-[var(--text-muted)]";
const section = "text-caption font-medium uppercase tracking-[0.14em] text-white/35";
const inputClass = "text-reading normal-case tracking-normal sm:text-body";

function initialValues(fields: CredentialField[]): Record<string, string> {
  return Object.fromEntries(fields.map((f) => [f.name, f.kind === "secret" ? "" : f.value]));
}

/**
 * Connection panel for integrations configured by entering a URL and key
 * (Object storage, Azure Speech, Home Assistant). Values are saved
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
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [tested, setTested] = useState<{ ok: boolean; message: string } | null>(null);
  const oneOf = item.requires_one_of ?? [];
  const check = integrationTests[item.id];
  // Test reads the saved connection, so unsaved edits are saved first.
  const credentialsDirty = JSON.stringify(values) !== JSON.stringify(initialValues(fields));
  const savedUrl = initialValues(fields).url;
  const readdressed = values.url !== savedUrl;
  const homeAssistant = item.id === "home-assistant";
  const calendar = item.id === "calendar";
  const linkBroken = calendar && !!item.connection.meta?.link_error;
  const speakers = useAnnouncementSpeakers(
    homeAssistant && item.configured && !item.managed_elsewhere ? savedUrl : null);
  const dirty = credentialsDirty || speakers.dirty;
  useSaveSection({ dirty: dirty && !item.managed_elsewhere, discard: () => { setValues(initialValues(fields)); speakers.reset(); } });

  if (item.managed_elsewhere) {
    return <Notice tone="warning" size="sm">
      {item.label} already has a saved connection that was set up another way. It can&apos;t be edited or removed from this form.
    </Notice>;
  }

  const remove = async () => {
    setBusy("disconnect"); setError(null); setNotice(null); setTested(null); setRemoveError(null);
    try {
      await integrationsApi.disconnect(item.id);
      setValues(initialValues(fields.map((f) => f.kind === "secret" ? { ...f, set: false } : { ...f, value: "" })));
      setConfirming(false);
      setNotice(`${item.label} settings removed.`);
      await onChanged();
    }
    catch (e) { setRemoveError(e instanceof Error ? e.message : "Integration request failed."); }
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
      } else if (check) {
        setTested(await check());
        if (calendar) await onChanged(); // the test also records whether the link still works
      }
    }
    catch (e) { setTested({ ok: false, message: e instanceof Error ? e.message : "Test failed." }); }
    finally { setBusy(null); }
  };

  return <div className="space-y-6">
    <form onSubmit={(event) => void save(event)} className="space-y-3">
      {item.limitations && <p className="text-body leading-6 text-amber-200">{item.limitations}</p>}
      {calendar && <p className="text-body leading-6 text-white/60">Bots can read your events and tell you what&apos;s on. They can&apos;t add, change or delete anything.</p>}
      {calendar && (!item.configured || linkBroken) && <CalendarLinkSteps />}
      <h3 className={section}>Credentials</h3>
      {fields.map((f) => {
        const stored = f.kind === "secret" && f.set;
        // A stored secret may be left blank to keep it.
        const required = f.required && !stored;
        return <label key={f.name} className={fieldClass}>
          <span>{f.label}{f.required ? "" : " (optional)"}{stored ? <span className="ml-2 normal-case tracking-normal text-emerald-200/80">Saved</span> : null}</span>
          <Input
            secret={f.kind === "secret"}
            type={f.kind === "url" ? "url" : "text"}
            name={f.name}
            required={required}
            value={values[f.name] ?? ""}
            placeholder={stored ? "Leave blank to keep the saved value" : f.placeholder}
            onChange={(e) => { setTested(null); setValues((v) => ({ ...v, [f.name]: e.target.value })); }}
            autoComplete="off"
            spellCheck={false}
            className={inputClass}
          />
        </label>;
      })}
      {oneOf.length > 1 && <p className="text-caption text-white/45">Fill in at least one of: {oneOf.map((n) => fields.find((f) => f.name === n)?.label ?? n).join(" or ")}.</p>}
      <p className="text-caption leading-relaxed text-white/45">{calendar
        ? "Anyone with this link can read the calendar, so it is encrypted in the database and never shown again. If it ever gets out, make a new one and paste it here: click “Reset” beside the secret address in Google Calendar, or “Unpublish” in Outlook and publish again."
        : "Keys are encrypted in the database and never shown again."}</p>
      {homeAssistant && item.configured && <AnnouncementSpeakers state={speakers} disabled={!!busy} readdressed={readdressed} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" size="lg" loading={busy === "save"} disabled={!!busy}>{item.configured ? "Save changes" : "Save"}</Button>
        {(check || homeAssistant) && <Button type="button" variant="secondary" size="lg" loading={busy === "test"} disabled={!!busy} onClick={() => void runTest()}>{`${dirty ? "Save and test" : "Test"}${homeAssistant ? " connection" : ""}`}</Button>}
      </div>
      {(notice || error) && <Notice tone={error ? "error" : "success"} size="sm" live>{error || notice}</Notice>}
      {linkBroken && !tested && !notice && !error && <Notice tone="warning" size="sm">This link doesn&apos;t work any more. If it was reset in Google Calendar, copy the new secret address and paste it above.</Notice>}
      {tested && <Notice tone={tested.ok ? "success" : "warning"} size="sm" live>{tested.message}</Notice>}
    </form>

    {item.configured && <section className="space-y-2 border-t border-white/[0.08] pt-4">
      <h3 className={section}>Danger zone</h3>
      {confirming
        ? <div className="flex flex-col gap-2 rounded-xl border border-red-400/25 bg-red-500/[0.07] p-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-caption text-red-100">Remove the saved {item.label} settings and keys?</p>
          <div className="flex gap-2"><Button variant="secondary" size="md" disabled={!!busy} onClick={() => { setConfirming(false); setRemoveError(null); }}>Cancel</Button>
            <Button variant="danger" size="md" loading={busy === "disconnect"} disabled={!!busy} onClick={() => void remove()}>Remove</Button></div>
        </div>
        : <Button variant="danger" size="md" disabled={!!busy} onClick={() => setConfirming(true)}>Remove {item.label}</Button>}
      {removeError && <Notice tone="error" size="sm">{removeError}</Notice>}
    </section>}
  </div>;
}
