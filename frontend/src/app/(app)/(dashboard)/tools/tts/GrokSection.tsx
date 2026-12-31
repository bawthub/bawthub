import { SaveState, SectionCard } from "./SectionCard";
import type { GrokSettings } from "./ttsSettingsApi";
import type { SettingsDraft } from "./useSettingsDraft";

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
            className={`rounded border px-2 py-1 text-caption pointer-coarse:min-h-11 ${value === o.value ? "border-cyan-300/55 bg-cyan-500/15 text-cyan-100" : "border-white/10 bg-white/5 text-white/55 hover:bg-white/10"}`}>
            {o.label}
          </button>
        ))}
      </div>
    </article>
  );
}

export default function GrokSection({ draft: s }: { draft: SettingsDraft<GrokSettings> }) {
  return (
    <SectionCard
      title="Grok"
      description="xAI streaming TTS. Saved values override the GROK_TTS_* env defaults; no restart."
      actions={<SaveState dirty={s.dirty} status={s.status} />}
    >
      <div className="@container"><div className="grid grid-cols-1 gap-3 @[34rem]:grid-cols-2">
        <ChoiceRow label="Latency mode" hint="Quality gives a clean first chunk; low latency starts ~60 ms sooner with a brief crackle."
          options={[{ value: null, label: "Default (env)" }, { value: 0, label: "Quality" }, { value: 1, label: "Low latency" }]}
          value={s.draft.latency_mode} onPick={(v) => s.set("latency_mode", v)} />
        <ChoiceRow label="Text normalization" hint="xAI rewrites numbers, dates and abbreviations before synthesis."
          options={[{ value: null, label: "Default (env)" }, { value: false, label: "Off" }, { value: true, label: "On" }]}
          value={s.draft.text_normalization} onPick={(v) => s.set("text_normalization", v)} />
      </div></div>
    </SectionCard>
  );
}
