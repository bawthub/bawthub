import { SaveControls, SectionCard } from "./SectionCard";
import type { PlaybackSettings, ProviderSection, TtsSettingsApi } from "./ttsSettingsApi";
import { useSettingsDraft } from "./useSettingsDraft";

export default function PlaybackSection({ section, api, onSaved }: {
  section: ProviderSection<PlaybackSettings>;
  api: TtsSettingsApi;
  onSaved?: (settings: PlaybackSettings) => void;
}) {
  const s = useSettingsDraft<PlaybackSettings>(section.settings, (delta) => api.patchSettings<PlaybackSettings>("playback", delta), { onSaved });
  const gain = s.draft.chat_output_gain;
  const defaultGain = section.defaults.chat_output_gain;
  return (
    <SectionCard
      title="Playback"
      description="Browser-side output level for chat voice (all providers). Applies on the next voice connection; no restart."
      actions={<SaveControls label="Playback settings" dirty={s.dirty} status={s.status} onSave={() => void s.save()} onDiscard={s.discard} />}
    >
      <div className="rounded-lg border border-white/10 bg-white/5 p-3">
        <div className="mb-1 flex items-center justify-between">
          <label htmlFor="chat-output-gain" className="text-caption font-medium text-white/80">Chat output gain</label>
          <span className="text-caption tabular-nums text-cyan-100">{gain.toFixed(2)}×</span>
        </div>
        <input id="chat-output-gain" type="range" min={0.5} max={4} step={0.05} value={gain}
          onChange={(e) => s.set("chat_output_gain", parseFloat(e.target.value))} className="w-full accent-cyan-400" />
        <div className="mt-1 flex justify-between text-caption text-white/40">
          <span>Quieter (0.5×)</span>
          <button type="button" onClick={() => s.set("chat_output_gain", defaultGain)} disabled={gain === defaultGain}
            className="underline decoration-white/20 hover:text-white/70 disabled:no-underline">Default {defaultGain}×</button>
          <span>Louder (4×)</span>
        </div>
      </div>
    </SectionCard>
  );
}
