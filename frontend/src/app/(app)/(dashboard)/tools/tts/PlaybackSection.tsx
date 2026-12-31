import type { ReactNode } from "react";
import { SaveControls, SectionCard } from "./SectionCard";
import type { PlaybackSettings, ProviderSection, TtsSettingsApi } from "./ttsSettingsApi";
import { useSettingsDraft } from "./useSettingsDraft";

/** One playback setting: its value, a slider, and a way back to the product's own. */
function Level({ id, label, shown, value, min, max, low, high, reset, onChange, children }: {
  id: string;
  label: string;
  shown: string;
  value: number;
  min: number;
  max: number;
  low: string;
  high: string;
  /** The product's own value and what its button says. */
  reset: { value: number; label: string };
  onChange: (value: number) => void;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-white/10 bg-white/5 p-3">
      <div className="mb-1 flex items-center justify-between">
        <label htmlFor={id} className="text-caption font-medium text-white/80">{label}</label>
        <span className="text-caption tabular-nums text-cyan-100">{shown}</span>
      </div>
      <input id={id} type="range" min={min} max={max} step={0.05} value={value} aria-valuetext={shown}
        onChange={(e) => onChange(parseFloat(e.target.value))} className="w-full accent-cyan-400" />
      <div className="mt-1 flex justify-between text-caption text-white/40">
        <span>{low}</span>
        <button type="button" onClick={() => onChange(reset.value)} disabled={value === reset.value}
          className="underline decoration-white/20 hover:text-white/70 disabled:no-underline">{reset.label}</button>
        <span>{high}</span>
      </div>
      {children}
    </div>
  );
}

export default function PlaybackSection({ section, api, onSaved }: {
  section: ProviderSection<PlaybackSettings>;
  api: TtsSettingsApi;
  onSaved?: (settings: PlaybackSettings) => void;
}) {
  const s = useSettingsDraft<PlaybackSettings>(section.settings, (delta) => api.patchSettings<PlaybackSettings>("playback", delta), { onSaved });
  const { chat_output_gain: gain, speech_speed: speed } = s.draft;
  const { chat_output_gain: productGain, speech_speed: productSpeed } = section.defaults;
  return (
    <SectionCard
      title="Playback"
      description="How fast and how loud bots speak. No restart."
      actions={<SaveControls label="Playback settings" dirty={s.dirty} status={s.status} onSave={() => void s.save()} onDiscard={s.discard} />}
    >
      <div className="space-y-3">
        <Level id="default-speech-speed" label="Default speech speed" shown={`${speed}×`} value={speed} min={0.8} max={1.5}
          low="Slower (0.8×)" high="Faster (1.5×)" reset={{ value: productSpeed, label: `Normal ${productSpeed}×` }}
          onChange={(v) => s.set("speech_speed", v)}>
          <p className="mt-2 text-caption text-white/60">
            For every bot and voice without a speed of its own, in chat and on calls, from the next reply. Moshi and Azure voices only.
          </p>
        </Level>
        <Level id="chat-output-gain" label="Chat output gain" shown={`${gain.toFixed(2)}×`} value={gain} min={0.5} max={4}
          low="Quieter (0.5×)" high="Louder (4×)" reset={{ value: productGain, label: `Default ${productGain}×` }}
          onChange={(v) => s.set("chat_output_gain", v)}>
          <p className="mt-2 text-caption text-white/60">Chat voice in this browser, all providers. Applies on the next voice connection.</p>
        </Level>
      </div>
    </SectionCard>
  );
}
