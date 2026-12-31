import { SaveState, SectionCard, SubHeading, fieldInput } from "./SectionCard";
import type { AzureSettings } from "./ttsSettingsApi";
import type { SettingsDraft } from "./useSettingsDraft";

type Preset = { value: string | null; label: string };
const presets = (values: string[], none = "Default"): Preset[] => [
  { value: null, label: none }, ...values.map((v) => ({ value: v, label: v })),
];

const PROSODY: Array<{ key: "default_rate" | "default_pitch" | "default_volume" | "default_range"; label: string; hint: string; presets: Preset[] }> = [
  { key: "default_rate", label: "Rate", hint: "±N%, x-slow…x-fast, or a multiplier.",
    presets: presets(["x-slow", "slow", "-25%", "+25%", "fast", "x-fast"]) },
  { key: "default_pitch", label: "Pitch", hint: "±N% / ±Nst / NHz, or x-low…x-high.",
    presets: presets(["x-low", "low", "-10%", "+10%", "high", "x-high"]) },
  { key: "default_volume", label: "Volume", hint: "0–100, relative (+10%), or silent…x-loud.",
    presets: presets(["x-soft", "soft", "medium", "loud", "x-loud"]) },
  { key: "default_range", label: "Pitch range", hint: "Pitch variability: ±N%, or x-low…x-high.",
    presets: presets(["x-low", "low", "medium", "high", "x-high"]) },
];
const SILENCE = [
  { key: "silence_leading_ms", label: "Leading" },
  { key: "silence_sentence_boundary_ms", label: "Sentence" },
  { key: "silence_tailing_ms", label: "Tailing" },
] as const;
const BREAKS = presets(["x-weak", "weak", "medium", "strong", "x-strong"]);
const EFFECTS: Preset[] = [{ value: null, label: "None" }, { value: "eq_car", label: "Car (eq_car)" }, { value: "eq_telecomhp8k", label: "Telecom (eq_telecomhp8k)" }];

export default function AzureSection({ draft }: { draft: SettingsDraft<AzureSettings> }) {
  return (
    <SectionCard
      title="Azure"
      description="Speech defaults for all Azure voices. A style or role of its own is under each voice's details. Any override switches Azure to buffered SSML (small first-audio cost). No restart."
      actions={<SaveState dirty={draft.dirty} status={draft.status} />}
    >
      <AzureSettingsGrid draft={draft} />
    </SectionCard>
  );
}

function PresetButtons({ options, value, onPick }: { options: Preset[]; value: string | null; onPick: (v: string | null) => void }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {options.map((p) => (
        <button key={p.label} type="button" onClick={() => onPick(p.value)}
          className={`rounded border px-1.5 py-0.5 text-caption pointer-coarse:min-h-11 ${value === p.value ? "border-cyan-300/55 bg-cyan-500/15 text-cyan-100" : "border-white/10 bg-white/5 text-white/55 hover:bg-white/10"}`}>
          {p.label}
        </button>
      ))}
    </div>
  );
}

function AzureSettingsGrid({ draft }: { draft: SettingsDraft<AzureSettings> }) {
  const { draft: values, set } = draft;
  const select = (key: "break_strength" | "effect", options: Preset[], label: string) => (
    <label className="flex flex-col text-caption text-white/55">
      {label}
      <select value={values[key] ?? ""} onChange={(e) => set(key, e.target.value || null)} className={`${fieldInput} mt-1`}>
        {options.map((p) => <option key={p.label} value={p.value ?? ""}>{p.label}</option>)}
      </select>
    </label>
  );
  return (
    <div className="@container space-y-2">
      <SubHeading title="Global SSML defaults" hint="Empty = no override." />
      <div className="grid grid-cols-1 gap-2 @[34rem]:grid-cols-2 @[56rem]:grid-cols-4">
        {PROSODY.map((f) => (
          <article key={f.key} className="rounded-lg border border-white/10 bg-white/5 p-3">
            <p className="text-caption font-semibold text-white">{f.label}</p>
            <p className="mt-0.5 text-caption text-white/55">{f.hint}</p>
            <input value={values[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value.trim() || null)}
              placeholder="(default)" aria-label={f.label} className={`${fieldInput} mt-2`} />
            <PresetButtons options={f.presets} value={values[f.key] ?? null} onPick={(v) => set(f.key, v)} />
          </article>
        ))}
        <article className="rounded-lg border border-white/10 bg-white/5 p-3 @[34rem]:col-span-2">
          <p className="text-caption font-semibold text-white">Silence (ms)</p>
          <p className="mt-0.5 text-caption text-white/55">Sentence boundary is the useful one — breathing room between sentences.</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {SILENCE.map((s) => (
              <label key={s.key} className="flex flex-col text-caption text-white/55">
                {s.label}
                <input type="number" min={0} max={20000} step={50} value={values[s.key] ?? ""} placeholder="off"
                  onChange={(e) => set(s.key, e.target.value === "" ? null : Number(e.target.value))} className={`${fieldInput} mt-1`} />
              </label>
            ))}
          </div>
        </article>
        <article className="rounded-lg border border-white/10 bg-white/5 p-3 @[34rem]:col-span-2">
          <p className="text-caption font-semibold text-white">Break &amp; effect</p>
          <p className="mt-0.5 text-caption text-white/55">Default &lt;break&gt; strength and optional audio post-processor.</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {select("break_strength", BREAKS, "Break")}
            {select("effect", EFFECTS, "Effect")}
          </div>
        </article>
      </div>
    </div>
  );
}
