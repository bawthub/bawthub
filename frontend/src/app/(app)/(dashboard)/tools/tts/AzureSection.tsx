import { useState } from "react";
import { Loader2, Play, Save, SlidersHorizontal } from "lucide-react";

import { AddVoiceButton, SaveControls, SectionCard, SubHeading } from "./SectionCard";
import type { AzureSettings, AzureVoiceConfig, ProviderSection, TtsSettingsApi, TtsVoice } from "./ttsSettingsApi";
import { useSettingsDraft, type SettingsDraft } from "./useSettingsDraft";
import type { VoicePreview } from "./useVoicePreview";
import type { AzureCatalogVoice } from "@/lib/voiceCatalog/azureCatalog";
import type { VoiceCatalogProvider } from "./VoiceBrowserModal";
import {
  EnabledToggle, VoiceActions, VoiceListError, fieldInput, useVoiceMutations, type VoicesChange,
} from "./voiceRows";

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
const ROLES = ["Girl", "Boy", "YoungAdultFemale", "YoungAdultMale", "OlderAdultFemale", "OlderAdultMale", "SeniorFemale", "SeniorMale"];

type Props = {
  section: ProviderSection<AzureSettings, AzureVoiceConfig>;
  catalog: AzureCatalogVoice[] | null;
  api: TtsSettingsApi;
  onVoicesChange: VoicesChange;
  preview: VoicePreview;
  onStudio: (voiceId: string) => void;
  onBrowseVoices: (provider: VoiceCatalogProvider) => void;
};

export default function AzureSection({ section, catalog, api, onVoicesChange, preview, onStudio, onBrowseVoices }: Props) {
  const settings = useSettingsDraft<AzureSettings>(section.settings, (delta) => api.patchSettings<AzureSettings>("azure", delta));
  const mutations = useVoiceMutations<AzureVoiceConfig>(api, "azure", onVoicesChange);
  return (
    <SectionCard
      title="Azure"
      description="Global SSML defaults plus per-voice style and role. Any override switches Azure to buffered SSML (small first-audio cost). No restart."
      badge={<span className="rounded-full border border-white/15 px-2 py-0.5 text-caption text-white/55">{section.voices.length} voices</span>}
      actions={<div className="flex flex-wrap items-center gap-2">
        <SaveControls label="Azure settings" dirty={settings.dirty} status={settings.status} onSave={() => void settings.save()} onDiscard={settings.discard} />
        <AddVoiceButton provider="Azure" onClick={() => onBrowseVoices("azure")} />
      </div>}
    >
      <AzureSettingsGrid draft={settings} />
      <div className="space-y-2">
        <SubHeading title="Voices" hint="Checked voices appear in voice pickers. With none curated, pickers show every Azure voice." />
        <VoiceListError message={mutations.error} />
        <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
          {section.voices.map((voice) => (
            <AzureVoiceRow key={voice.id} voice={voice} meta={catalog?.find((c) => c.id === voice.id)}
              busy={mutations.busyId === voice.id} onSave={mutations.upsert} onRemove={() => void mutations.remove(voice.id)}
              prosody={settings.draft} preview={preview} onStudio={onStudio} />
          ))}
        </div>
      </div>
    </SectionCard>
  );
}

function PresetButtons({ options, value, onPick }: { options: Preset[]; value: string | null; onPick: (v: string | null) => void }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {options.map((p) => (
        <button key={p.label} type="button" onClick={() => onPick(p.value)}
          className={`rounded border px-1.5 py-0.5 text-caption ${value === p.value ? "border-cyan-300/55 bg-cyan-500/15 text-cyan-100" : "border-white/10 bg-white/5 text-white/55 hover:bg-white/10"}`}>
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
    <div className="space-y-2">
      <SubHeading title="Global SSML defaults" hint="Empty = no override." />
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-4">
        {PROSODY.map((f) => (
          <article key={f.key} className="rounded-lg border border-white/10 bg-white/5 p-3">
            <p className="text-caption font-semibold text-white">{f.label}</p>
            <p className="mt-0.5 text-caption text-white/55">{f.hint}</p>
            <input value={values[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value.trim() || null)}
              placeholder="(default)" aria-label={f.label} className={`${fieldInput} mt-2`} />
            <PresetButtons options={f.presets} value={values[f.key] ?? null} onPick={(v) => set(f.key, v)} />
          </article>
        ))}
        <article className="rounded-lg border border-white/10 bg-white/5 p-3 md:col-span-2">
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
        <article className="rounded-lg border border-white/10 bg-white/5 p-3 md:col-span-2">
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

const list = (csv?: string) => (csv ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const tuningOf = (c: AzureVoiceConfig) => ({ style: c.style ?? null, style_degree: c.style_degree ?? null, role: c.role ?? null });

function AzureVoiceRow({ voice, meta, busy, onSave, onRemove, prosody, preview, onStudio }: {
  voice: TtsVoice<AzureVoiceConfig>;
  meta: AzureCatalogVoice | undefined;
  busy: boolean;
  onSave: (voice: TtsVoice<AzureVoiceConfig>) => Promise<boolean>;
  onRemove: () => void;
  prosody: AzureSettings;
  preview: VoicePreview;
  onStudio: (voiceId: string) => void;
}) {
  const saved = tuningOf(voice.config);
  const [tuning, setTuning] = useState(saved);
  const [open, setOpen] = useState(false);
  const dirty = JSON.stringify(tuning) !== JSON.stringify(saved);
  const hasOverride = Boolean(tuning.style || tuning.role || tuning.style_degree != null);
  const styles = list(meta?.extras.style_list);
  const roles = list(meta?.extras.role_list);
  const supportsRole = Boolean(meta?.extras.supports_role) || roles.length > 0;
  const locale = meta?.extras.locale ?? "";
  const stem = (locale ? voice.id.replace(`${locale}-`, "") : voice.id).split(":")[0].replace(/(Multilingual)?Neural$/, "");
  const tier = meta?.extras.voice_type === "NeuralHD" ? "Neural HD" : meta?.extras.voice_type || "Neural";
  const label = meta?.name || voice.id;

  const persistTuning = async () => {
    const config = Object.fromEntries(Object.entries(tuning).filter(([, v]) => v !== null && v !== "")) as AzureVoiceConfig;
    await onSave({ ...voice, config });
  };
  const previewTuning = () => {
    const overrides: Record<string, unknown> = { ...Object.fromEntries(Object.entries(tuning).filter(([, v]) => v != null)) };
    if (prosody.default_rate) overrides.rate = prosody.default_rate;
    if (prosody.default_pitch) overrides.pitch = prosody.default_pitch;
    if (prosody.default_volume) overrides.volume = prosody.default_volume;
    void preview.play(voice.id, overrides);
  };

  return (
    <div className={`rounded-lg border bg-white/5 px-3 py-2 ${dirty ? "border-amber-300/40" : hasOverride ? "border-cyan-300/40" : "border-white/10"}`}>
      <div className="flex items-center gap-2">
        <EnabledToggle checked={voice.enabled} disabled={busy} label={label} onChange={(enabled) => void onSave({ ...voice, enabled })} />
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-x-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.6fr)_minmax(0,1.6fr)_minmax(0,0.8fr)]">
          <span className="truncate text-caption text-white/85" title={voice.id}>{stem}</span>
          <span className="truncate text-caption text-white/50">{locale}</span>
          <span className="truncate text-caption text-white/80" title={label}>{label}</span>
          <span className="truncate text-caption text-white/50">{tier}</span>
        </div>
        <VoiceActions voiceId={voice.id} label={label} preview={preview} onStudio={onStudio} onRemove={onRemove} busy={busy}>
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`Tune ${label}`}
            title={styles.length === 0 && !supportsRole ? "No style/role overrides for this voice" : "Per-voice tuning"}
            className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border p-1.5 sm:min-h-0 sm:min-w-0 ${hasOverride ? "border-cyan-300/55 bg-cyan-500/15 text-cyan-100" : "border-amber-300/35 bg-amber-500/12 text-amber-100 hover:bg-amber-500/20"}`}>
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>
        </VoiceActions>
      </div>
      {open && (
        <div className="mt-2 grid grid-cols-1 gap-2 rounded-md border border-white/10 bg-slate-950/40 p-2 sm:grid-cols-3">
          <label className="flex flex-col text-caption text-white/55">
            Style
            {styles.length === 0 ? <span className="mt-1 px-2 py-1 text-white/35">No styles for this voice</span> : (
              <select value={tuning.style ?? ""} onChange={(e) => setTuning({ ...tuning, style: e.target.value || null })} className={`${fieldInput} mt-1`}>
                <option value="">Neutral (no override)</option>
                {styles.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            )}
          </label>
          <label className="flex flex-col text-caption text-white/55">
            Style degree
            <input type="number" min={0.01} max={2} step={0.05} disabled={!tuning.style} value={tuning.style_degree ?? ""}
              placeholder={tuning.style ? "1.00 (default)" : "Pick a style first"}
              onChange={(e) => setTuning({ ...tuning, style_degree: e.target.value === "" ? null : Number(e.target.value) })}
              className={`${fieldInput} mt-1 disabled:opacity-50`} />
          </label>
          <label className="flex flex-col text-caption text-white/55">
            Role
            {!supportsRole ? <span className="mt-1 px-2 py-1 text-white/35">Role not supported</span> : (
              <select value={tuning.role ?? ""} onChange={(e) => setTuning({ ...tuning, role: e.target.value || null })} className={`${fieldInput} mt-1`}>
                <option value="">No role override</option>
                {(roles.length > 0 ? roles : ROLES).map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            )}
          </label>
          <div className="flex flex-wrap items-center justify-end gap-1 sm:col-span-3">
            <button type="button" onClick={() => setTuning({ style: null, style_degree: null, role: null })} disabled={!hasOverride}
              className="rounded border border-white/15 bg-white/5 px-2 py-1 text-caption text-white/70 hover:bg-white/10 disabled:opacity-40">Clear</button>
            <button type="button" onClick={previewTuning} disabled={preview.loadingId === voice.id}
              className="inline-flex items-center gap-1 rounded border border-cyan-300/55 bg-cyan-500/15 px-2 py-1 text-caption text-cyan-100 hover:bg-cyan-500/25 disabled:opacity-40">
              {preview.loadingId === voice.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />} Preview
            </button>
            <button type="button" onClick={() => void persistTuning()} disabled={!dirty || busy}
              className="inline-flex items-center gap-1 rounded border border-emerald-300/60 bg-emerald-500/20 px-2 py-1 text-caption text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-40">
              <Save className="h-3 w-3" /> Save tuning
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
