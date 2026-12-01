import { useEffect, useState, type FormEvent } from "react";
import { parseNumberInput } from "../_lib/numberInput";
import { SaveControls, SectionCard } from "./SectionCard";
import type { PocketSettings, PocketVoiceConfig, PocketWorkerVoice, ProviderSection, TtsSettingsApi } from "./ttsSettingsApi";
import { useSettingsDraft } from "./useSettingsDraft";
import type { VoicePreview } from "./useVoicePreview";
import { useVoiceMutations, VoiceActions, type VoicesChange } from "./voiceRows";

const input = "min-h-11 w-full min-w-0 rounded-lg border border-white/20 bg-slate-950/70 px-3 text-reading text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";
const button = "min-h-11 rounded-lg border border-white/20 px-3 text-body text-white/90 hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-40";

type Props = {
  section: ProviderSection<PocketSettings, PocketVoiceConfig>;
  api: TtsSettingsApi;
  preview: VoicePreview;
  onStudio: (id: string) => void;
  onVoicesChange: VoicesChange;
};

export default function PocketSection({ section, api, preview, onStudio, onVoicesChange, cloning }: Props & {
  /** False when the worker runs preset-only (no cloning model); undefined when
   *  unknown (form offered); null while the first status read is pending (neither). */
  cloning?: boolean | null;
}) {
  const s = useSettingsDraft<PocketSettings>(section.settings, (delta) => api.patchSettings<PocketSettings>("pocket", delta));
  const voices = useVoiceMutations<PocketVoiceConfig>(api, "pocket", onVoicesChange);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [worker, setWorker] = useState<PocketWorkerVoice[] | null>(null);
  const [workerError, setWorkerError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api.pocketWorkerVoices().then((result) => {
      if (current) { setWorker(result.voices); setWorkerError(null); }
    }).catch(() => {
      if (current) { setWorker(null); setWorkerError("Worker unavailable — clone readiness could not be checked."); }
    });
    return () => { current = false; };
  }, [api, section.voices]);

  const register = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get("reference");
    if (!(file instanceof File) || !file.size || file.size > 10 * 1024 * 1024) {
      setError("Choose a nonempty WAV reference up to 10 MiB.");
      return;
    }
    setBusy(true); setError(null);
    try {
      const saved = await api.registerPocketVoice(data);
      onVoicesChange<PocketVoiceConfig>("pocket", (rows) => [...rows.filter((row) => row.id !== saved.id), saved]);
      form.reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Registration failed");
    } finally { setBusy(false); }
  };

  return <SectionCard title="Pocket · CPU voice cloning" defaultOpen
    description="Your approved reference voice, synthesized locally. Opt-in; does not replace Moshi."
    actions={<SaveControls label="Pocket settings" dirty={s.dirty} status={s.status} onSave={() => void s.save()} onDiscard={s.discard} />}>
    <p className="text-body leading-relaxed text-white/70">Speech synthesis uses CPU only. Microphone conversations still require GPU speech recognition. First-utterance speed versus Moshi has not yet passed live acceptance.</p>
    <label className="flex min-h-11 items-center gap-3 text-reading text-white/90">
      <input type="checkbox" checked={s.draft.enabled} onChange={(e) => s.set("enabled", e.target.checked)} className="h-5 w-5 accent-cyan-400" />
      Enable Pocket as a selectable provider
    </label>
    <label className="block space-y-1 text-body text-white/80">CPU worker URL
      <input className={input} value={s.draft.service_url} onChange={(e) => s.set("service_url", e.target.value)} type="url" />
    </label>
    <label className="block space-y-1 text-body text-white/80">Local voice library folder
      <input className={input} value={s.draft.library_root ?? ""} onChange={(e) => s.set("library_root", e.target.value)} placeholder="/voice-library" />
      <span className="block text-caption text-white/55">Reference WAVs Add Voice can browse by folder, as a path inside the voice backend.</span>
    </label>
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      {([
        ["first_segment_chars", "First phrase characters", 12, 200],
        ["segment_chars", "Following phrase characters", 40, 500],
        ["flush_after_ms", "Text wait limit (ms)", 50, 2000],
      ] as const).map(([key, label, min, max]) => <label key={key} className="space-y-1 text-body text-white/80">{label}
        <input className={input} type="number" min={min} max={max} value={s.draft[key]} onChange={(e) => s.set(key, parseNumberInput(e.target.value) ?? s.baseline[key])} />
      </label>)}
    </div>
    <p className="text-body text-white/60">Pocket needs complete phrases. Shorter buffers start sooner but may reduce phrasing quality; these controls do not guarantee Moshi-level latency.</p>
    {workerError && <p role="status" className="text-body text-amber-200">{workerError}</p>}
    {voices.error && <p role="alert" className="text-body text-rose-300">{voices.error}</p>}
    <div className="space-y-3">
      {section.voices.map((voice) => {
        const runtime = worker?.find((v) => v.voice_id === voice.config.voice_id);
        const ready = runtime?.available && runtime.state_sha256 === voice.config.state_sha256 && runtime.model_revision === voice.config.model_revision;
        return <article key={voice.id} className="space-y-2 rounded-lg border border-white/10 p-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <label className="flex min-h-11 min-w-0 items-center gap-3 text-reading text-white/90">
              <input type="checkbox" className="h-5 w-5 shrink-0 accent-cyan-400" checked={voice.enabled} disabled={voices.busyId === voice.id}
                onChange={(e) => void voices.upsert({ ...voice, enabled: e.target.checked })} />
              <span className="break-words">{voice.name}</span>
            </label>
            <VoiceActions voiceId={voice.id} label={voice.name} preview={preview} onStudio={onStudio}
              onRemove={() => void voices.remove(voice.id)} busy={voices.busyId === voice.id} />
          </div>
          <p className="break-words text-body text-white/70">{voice.config.source_label} · {worker === null ? "Readiness unknown" : ready ? "Voice state ready" : "Missing or incompatible voice state"}</p>
          <details className="text-body text-white/60"><summary className="min-h-11 cursor-pointer py-3">Reference provenance</summary>
            <dl className="space-y-2 break-all"><dt>Source SHA-256</dt><dd>{voice.config.source_sha256}</dd><dt>Model revision</dt><dd>{voice.config.model_revision}</dd><dt>Voice state SHA-256</dt><dd>{voice.config.state_sha256}</dd></dl>
          </details>
        </article>;
      })}
      {!section.voices.length && <p className="text-body text-white/60">No cloned voices registered yet.</p>}
    </div>
    {cloning === null ? null : cloning === false ? (
      // TASK-2658: a preset-only worker would refuse the upload; say so instead.
      <p data-pocket-no-cloning="" className="border-t border-white/10 pt-4 text-body text-white/60">
        Copying a voice from a recording needs voice cloning, which isn&apos;t on yet. Its built-in voices still work.{" "}
        <a href="#voice-cloning" className="underline decoration-white/40 underline-offset-2 hover:text-white">Turn on voice cloning</a>
      </p>
    ) : (
    <form onSubmit={(e) => void register(e)} className="space-y-3 border-t border-white/10 pt-4">
      <h3 className="font-semibold text-white/90">Register an approved voice</h3>
      <fieldset disabled={busy} className="space-y-3 disabled:opacity-50">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="space-y-1 text-body text-white/80">Voice ID<input className={input} name="voice_id" required pattern="[a-z][a-z0-9_-]{0,63}" maxLength={64} placeholder="melina" /></label>
          <label className="space-y-1 text-body text-white/80">Display name<input className={input} name="name" required maxLength={128} placeholder="Melina" /></label>
        </div>
        <label className="block space-y-1 text-body text-white/80">Reference source<input className={input} name="source_label" required maxLength={256} placeholder="Approved recording / collection" /></label>
        <label className="block space-y-1 text-body text-white/80">Reference WAV · up to 10 MiB<input className={`${input} py-2`} name="reference" type="file" accept="audio/wav,.wav" required /></label>
        <label className="flex min-h-11 items-center gap-3 text-body text-white/80"><input className="h-5 w-5 shrink-0 accent-cyan-400" name="consent_attested" type="checkbox" value="true" required />I have permission to clone and use this voice.</label>
        <p className="text-body text-white/60">Original audio is preserved. Voice IDs are immutable; use a new ID for a different recording. Removing a catalog entry does not delete its source.</p>
        <button className={button} disabled={busy} type="submit">{busy ? "Preparing voice…" : "Register cloned voice"}</button>
      </fieldset>
      {error && <p role="alert" className="text-body text-rose-300">{error}</p>}
    </form>
    )}
  </SectionCard>;
}
