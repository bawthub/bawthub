import { useState } from "react";
import { Save } from "lucide-react";

import { voiceIconButton } from "@/app/chat/voice/VoiceRow";
import { AddVoiceButton, SaveControls, SectionCard, SubHeading } from "./SectionCard";
import type {
  MoshiFieldMeta, MoshiSettings, MoshiVoiceConfig, ProviderSection, TtsSettingsApi, TtsVoice,
} from "./ttsSettingsApi";
import { useSettingsDraft, type SettingsDraft } from "./useSettingsDraft";
import type { VoiceAudition } from "@/app/voiceCatalog/useVoiceAudition";
import { Link } from "react-router-dom";
import { Blend } from "lucide-react";
import type { AddProvider } from "@/app/voiceCatalog/addableVoices";
import {
  SavedVoiceList, SavedVoiceRow, VoiceListError, fieldInput, useSavedVoiceList, useVoiceMutations, type SavedVoiceItem, type VoicesChange,
} from "./voiceRows";

type Props = {
  section: ProviderSection<MoshiSettings, MoshiVoiceConfig>;
  fields: MoshiFieldMeta[];
  api: TtsSettingsApi;
  backendServerUrl: string;
  /** Re-reads the saved voices after a rename or delete. */
  onReloadVoices: () => Promise<unknown>;
  onVoicesChange: VoicesChange;
  preview: VoiceAudition;
  onStudio: (voiceId: string) => void;
  onBrowseVoices: (provider: AddProvider) => void;
  /** False when this install has no Moshi server to add voices to (TASK-2658);
   *  null while its status is still being read (no Add, no "not running" note). */
  available?: boolean | null;
};

export default function MoshiSection({ section, fields, api, backendServerUrl, onReloadVoices, onVoicesChange, preview, onStudio, onBrowseVoices, available = true }: Props) {
  const settings = useSettingsDraft<MoshiSettings>(
    section.settings,
    (delta) => api.patchSettings<MoshiSettings>("moshi", delta),
    { savedMessage: (r) => (r.restart_required ? "Saved. Restart TTS to apply." : "Saved.") },
  );
  return (
    <SectionCard
      title="Moshi"
      description="Self-hosted Kyutai TTS. Engine settings are written to tts.toml and need a TTS restart."
      badge={<span className="rounded-full border border-white/15 px-2 py-0.5 text-caption text-white/55">{section.voices.length} voices</span>}
      actions={<div className="flex flex-wrap items-center gap-2">
        <SaveControls label="Moshi settings" dirty={settings.dirty} status={settings.status} onSave={() => void settings.save()} onDiscard={settings.discard} />
        {available && <AddVoiceButton provider="Moshi" onClick={() => onBrowseVoices("moshi")} />}
      </div>}
    >
      {available === false && (
        <p className="mb-3 text-body text-white/60">Moshi voices need the Moshi voice server, which isn&apos;t running on this install.</p>
      )}
      <MoshiSettingsGrid draft={settings} defaults={section.defaults} fields={fields} />
      <MoshiVoices voices={section.voices} api={api} backendServerUrl={backendServerUrl} onReloadVoices={onReloadVoices} onVoicesChange={onVoicesChange} preview={preview} onStudio={onStudio} />
    </SectionCard>
  );
}

function snap(meta: MoshiFieldMeta, raw: string): number | null {
  let value = Number(raw);
  if (!Number.isFinite(value)) return null;
  if (meta.min != null) value = Math.max(meta.min, value);
  if (meta.max != null) value = Math.min(meta.max, value);
  if (meta.allowed_values?.length) {
    value = meta.allowed_values.reduce((best, c) => (Math.abs(c - value) < Math.abs(best - value) ? c : best));
  }
  // Integer knobs step by whole numbers.
  if (meta.step != null && Number.isInteger(meta.step)) value = Math.round(value);
  return value;
}

function DefaultButton({ isDefault, onClick, value }: { isDefault: boolean; onClick: () => void; value: unknown }) {
  return (
    <button type="button" onClick={onClick} disabled={isDefault} title={`Reset to default (${String(value)})`}
      className="shrink-0 rounded border border-amber-300/35 bg-amber-500/12 px-1.5 py-0.5 text-caption text-amber-100 hover:bg-amber-500/20 disabled:opacity-40">
      Default
    </button>
  );
}

function MoshiSettingsGrid({ draft, defaults, fields }: {
  draft: SettingsDraft<MoshiSettings>; defaults: MoshiSettings; fields: MoshiFieldMeta[];
}) {
  const { draft: values, set } = draft;
  const allDefault = (Object.keys(defaults) as (keyof MoshiSettings)[]).every((k) => values[k] === defaults[k]);
  const resetAll = () => (Object.keys(defaults) as (keyof MoshiSettings)[]).forEach((k) => set(k, defaults[k]));
  return (
    <div className="space-y-2">
      <SubHeading title="Engine settings" hint="Amber = differs from the default."
        actions={<button type="button" onClick={resetAll} disabled={allDefault}
          className="rounded-md border border-amber-300/35 bg-amber-500/12 px-2 py-0.5 text-caption text-amber-100 hover:bg-amber-500/20 disabled:opacity-40">
          Reset all to defaults</button>} />
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
        {fields.map((meta) => {
          const value = values[meta.key] as number;
          const isDefault = value === defaults[meta.key];
          const onInput = (raw: string) => { const v = snap(meta, raw); if (v !== null) set(meta.key, v); };
          return (
            <article key={meta.key} className={`rounded-lg border bg-white/5 p-3 ${isDefault ? "border-white/10" : "border-amber-300/30"}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-caption font-semibold text-white">{meta.label}</p>
                  <p className="mt-0.5 text-caption text-white/55">{meta.description}</p>
                </div>
                <DefaultButton isDefault={isDefault} value={defaults[meta.key]} onClick={() => set(meta.key, defaults[meta.key])} />
              </div>
              <input type="range" min={meta.min ?? undefined} max={meta.max ?? undefined} step={meta.step ?? undefined}
                value={value} onChange={(e) => onInput(e.target.value)} aria-label={meta.label}
                className={`mt-2 w-full ${isDefault ? "accent-cyan-400" : "accent-amber-400"}`} />
              <div className="mt-1 flex items-center gap-2">
                <input type="number" min={meta.min ?? undefined} max={meta.max ?? undefined} step={meta.step ?? undefined}
                  value={value} onChange={(e) => onInput(e.target.value)} aria-label={`${meta.label} value`}
                  className={`${fieldInput} w-24`} />
                <span className="text-caption text-white/45">
                  {meta.allowed_values?.length ? `one of ${meta.allowed_values.join(", ")}` : `${meta.min} – ${meta.max}`}
                </span>
              </div>
              <p className="mt-1.5 text-caption text-white/50">Low: {meta.impact_low}</p>
              <p className="text-caption text-white/50">High: {meta.impact_high}</p>
            </article>
          );
        })}
        {(["default_voice", "voice_folder"] as const).map((key) => (
          <article key={key} className={`rounded-lg border bg-white/5 p-3 ${values[key] === defaults[key] ? "border-white/10" : "border-amber-300/30"}`}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-caption font-semibold text-white">{key === "default_voice" ? "Default voice path" : "Voice folder"}</p>
                <p className="mt-0.5 text-caption text-white/55">
                  {key === "default_voice" ? "Used when a client doesn't specify a voice." : "Glob for voice model files on the TTS server."}
                </p>
              </div>
              <DefaultButton isDefault={values[key] === defaults[key]} value={defaults[key]} onClick={() => set(key, defaults[key])} />
            </div>
            <input value={values[key]} onChange={(e) => set(key, e.target.value)} aria-label={key} className={`${fieldInput} mt-2`} />
          </article>
        ))}
        <article className={`rounded-lg border bg-white/5 p-3 ${values.cfg_is_no_text === defaults.cfg_is_no_text ? "border-white/10" : "border-amber-300/30"}`}>
          <div className="flex items-start justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-caption font-semibold text-white">
              <input type="checkbox" checked={values.cfg_is_no_text} onChange={(e) => set("cfg_is_no_text", e.target.checked)} className="h-4 w-4 accent-cyan-400" />
              CFG uses no-text baseline
            </label>
            <DefaultButton isDefault={values.cfg_is_no_text === defaults.cfg_is_no_text} value={defaults.cfg_is_no_text} onClick={() => set("cfg_is_no_text", defaults.cfg_is_no_text)} />
          </div>
          <p className="mt-1 text-caption text-white/50">Leave on for standard classifier-free guidance.</p>
        </article>
      </div>
    </div>
  );
}

function MoshiVoices({ voices, api, backendServerUrl, onReloadVoices, onVoicesChange, preview, onStudio }: {
  voices: TtsVoice<MoshiVoiceConfig>[];
} & Pick<Props, "api" | "backendServerUrl" | "onReloadVoices" | "onVoicesChange" | "preview" | "onStudio">) {
  const mutations = useVoiceMutations<MoshiVoiceConfig>(api, "moshi", onVoicesChange);
  const items = useSavedVoiceList(backendServerUrl, "moshi", voices, onReloadVoices);
  return (
    <div className="space-y-2">
      <SubHeading title="Voices" hint="Checked voices appear in voice pickers. Changes save immediately." />
      <VoiceListError message={mutations.error} />
      <Link to="/voice/voices/mixer"
        className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-white/15 bg-white/5 px-3 text-caption text-white/80 hover:bg-white/10 sm:min-h-8">
        <Blend className="h-3.5 w-3.5" /> Voice mixer
      </Link>
      {voices.length === 0 ? (
        <p className="rounded-lg border border-dashed border-white/15 bg-slate-950/40 p-4 text-caption text-white/60">
          No Moshi voices curated — pickers show the full seed catalog. Add voices to curate the list.
        </p>
      ) : (
        <SavedVoiceList>
          {items.map((item) => (
            <MoshiVoiceRow key={item.voice.id} item={item} busy={mutations.busyId === item.voice.id}
              onSave={mutations.upsert} preview={preview} onStudio={onStudio} />
          ))}
        </SavedVoiceList>
      )}
    </div>
  );
}

function MoshiVoiceRow({ item, busy, onSave, preview, onStudio }: {
  item: SavedVoiceItem<MoshiVoiceConfig>;
  busy: boolean;
  onSave: (voice: TtsVoice<MoshiVoiceConfig>) => Promise<boolean>;
  preview: VoiceAudition;
  onStudio: (voiceId: string) => void;
}) {
  const { voice } = item;
  const saved = { path: voice.config.path_on_server, description: voice.config.description ?? "" };
  const [draft, setDraft] = useState(saved);
  const dirty = draft.path !== saved.path || draft.description !== saved.description;
  const save = async () => {
    const next = { path: draft.path.trim(), description: draft.description.trim() };
    const ok = await onSave({
      ...voice,
      config: { ...voice.config, path_on_server: next.path, description: next.description || undefined },
    });
    if (ok) setDraft(next);
  };
  return (
    <SavedVoiceRow item={item} provider="moshi" preview={preview} onStudio={onStudio} busy={busy}
      onEnabled={(enabled) => void onSave({ ...voice, enabled })} subline={[voice.id]}
      extra={<>
        {voice.config.mix?.length ? (
          <Link to={`/voice/voices/mixer?mix=${encodeURIComponent(voice.id)}`} title="Edit mix" aria-label={`Edit mix ${voice.name}`}
            className={`${voiceIconButton()} text-white/70 hover:text-cyan-200`}>
            <Blend aria-hidden="true" className="h-4 w-4" />
          </Link>
        ) : null}
        {dirty && (
          <button type="button" onClick={() => void save()} disabled={busy || !draft.path.trim()} title="Save voice" aria-label={`Save ${voice.name}`}
            className={`${voiceIconButton()} text-emerald-300 hover:text-emerald-100`}>
            <Save aria-hidden="true" className="h-4 w-4" />
          </button>
        )}
      </>}>
      <div className="grid grid-cols-1 gap-2 px-2.5 pb-2 sm:grid-cols-2">
        <input value={draft.path} onChange={(e) => setDraft({ ...draft, path: e.target.value })} placeholder="Path on server" aria-label={`Path on server for ${voice.name}`} className={fieldInput} />
        <input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Description" aria-label={`Description of ${voice.name}`} className={fieldInput} />
      </div>
      {voice.unavailable_reason && (
        <p role="status" className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2 text-caption text-amber-200">
          <span className="rounded border border-amber-300/40 bg-amber-500/15 px-1.5 py-0.5 font-medium">Unavailable</span>
          <span>{voice.unavailable_reason}</span>
          {/_enhanced\.wav$/i.test(voice.config.path_on_server) && (
            <span className="text-white/60">Alternative: {voice.config.path_on_server.replace(/_enhanced(\.wav)$/i, "$1")}</span>
          )}
        </p>
      )}
    </SavedVoiceRow>
  );
}
