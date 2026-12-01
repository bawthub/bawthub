import { SaveControls, SectionCard } from "./SectionCard";
import type { GrokSettings, ProviderSection, TtsSettingsApi } from "./ttsSettingsApi";
import { useSettingsDraft } from "./useSettingsDraft";

type Choice<T> = { value: T | null; label: string };

function ChoiceRow<T>({ label, hint, options, value, onPick }: {
  label: string; hint: string; options: Choice<T>[]; value: T | null; onPick: (v: T | null) => void;
}) {
  return (
    <article className="rounded-lg border border-white/10 bg-white/5 p-3">
      <p className="text-caption font-semibold text-white">{label}</p>
      <p className="mt-0.5 text-caption text-white/55">{hint}</p>
      <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.label} type="button" role="radio" aria-checked={value === o.value} onClick={() => onPick(o.value)}
            className={`min-h-11 rounded border px-2 py-1 text-caption sm:min-h-0 ${value === o.value ? "border-cyan-300/55 bg-cyan-500/15 text-cyan-100" : "border-white/10 bg-white/5 text-white/55 hover:bg-white/10"}`}>
            {o.label}
          </button>
        ))}
      </div>
    </article>
  );
}

export default function GrokSection({ section, api }: { section: ProviderSection<GrokSettings>; api: TtsSettingsApi }) {
  const s = useSettingsDraft<GrokSettings>(section.settings, (delta) => api.patchSettings<GrokSettings>("grok", delta));
  return (
    <SectionCard
      title="Grok"
      description="xAI streaming TTS. Saved values override the GROK_TTS_* env defaults; no restart."
      actions={<SaveControls label="Grok settings" dirty={s.dirty} status={s.status} onSave={() => void s.save()} onDiscard={s.discard} />}
    >
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <ChoiceRow label="Latency mode" hint="Quality gives a clean first chunk; low latency starts ~60 ms sooner with a brief crackle."
          options={[{ value: null, label: "Default (env)" }, { value: 0, label: "Quality" }, { value: 1, label: "Low latency" }]}
          value={s.draft.latency_mode} onPick={(v) => s.set("latency_mode", v)} />
        <ChoiceRow label="Text normalization" hint="xAI rewrites numbers, dates and abbreviations before synthesis."
          options={[{ value: null, label: "Default (env)" }, { value: false, label: "Off" }, { value: true, label: "On" }]}
          value={s.draft.text_normalization} onPick={(v) => s.set("text_normalization", v)} />
      </div>
    </SectionCard>
  );
}
