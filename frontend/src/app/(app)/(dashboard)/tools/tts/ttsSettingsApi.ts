import { requestJson } from "@/lib/apiClient";
import { noteDefaultSpeed } from "./defaultSpeed";

// TTS settings API (TASK-946). Backend: bawthub/tts/settings/admin_routes.py.
// Settings save per provider (only changed fields); voices save per voice.

export type MoshiSettings = {
  batch_size: number;
  voice_folder: string;
  default_voice: string;
  temp: number;
  cfg_coef: number;
  cfg_is_no_text: boolean;
  padding_between: number;
  padding_bonus: number;
  n_q: number;
  max_padding: number;
  initial_padding: number;
  final_padding: number;
  interleaved_text_only: number;
  /** Minutes unused before Moshi stops, 0 for never; older voice backends don't send it. */
  idle_sleep_minutes?: number;
};

export type AzureSettings = {
  default_rate: string | null;
  default_pitch: string | null;
  default_volume: string | null;
  default_range: string | null;
  silence_leading_ms: number | null;
  silence_tailing_ms: number | null;
  silence_sentence_boundary_ms: number | null;
  break_strength: string | null;
  effect: string | null;
};

export type GrokSettings = {
  latency_mode: number | null;
  text_normalization: boolean | null;
};

export type PocketSettings = {
  enabled: boolean;
  service_url: string;
  segment_chars: number;
  flush_after_ms: number;
  /** Folder of local reference WAVs inside the voice backend (TASK-2133). */
  library_root: string;
};
export type PocketVoiceConfig = {
  voice_id: string;
  source_sha256: string;
  state_sha256: string;
  model_revision: string;
  source_label: string;
};
export type PocketWorkerVoice = PocketVoiceConfig & { available: boolean; detail?: string };

export type PlaybackSettings = {
  chat_output_gain: number;
  /** The speed of every bot and voice with none of its own. */
  speech_speed: number;
};

export type MoshiMixSource = { path: string; weight: number };
export type MoshiVoiceConfig = { path_on_server: string; description?: string; local?: boolean; mix?: MoshiMixSource[]; /** Playback speed at the same pitch; absent follows the site's. */ speed?: number };
export type AzureVoiceConfig = { style?: string | null; style_degree?: number | null; role?: string | null };

export type TtsVoice<C = Record<string, unknown>> = {
  id: string;
  name: string;
  enabled: boolean;
  config: C;
  /** Set when the voice can't be synthesized as configured (TASK-1791:
   *  a Moshi path with no speaker embedding). The row is kept, not deleted. */
  unavailable_reason?: string;
};

export type ProviderSection<S, C = never> = {
  settings: S;
  defaults: S;
} & ([C] extends [never] ? object : { voices: TtsVoice<C>[] });

export type MoshiFieldMeta = {
  key: keyof MoshiSettings;
  label: string;
  description: string;
  min: number | null;
  max: number | null;
  step: number | null;
  allowed_values: number[] | null;
  impact_low: string;
  impact_high: string;
  requires_restart: boolean;
};

export type TtsConfig = {
  providers: {
    moshi: ProviderSection<MoshiSettings, MoshiVoiceConfig>;
    azure: ProviderSection<AzureSettings, AzureVoiceConfig>;
    grok: ProviderSection<GrokSettings, Record<string, never>>;
    playback: ProviderSection<PlaybackSettings>;
    // Optional while the shared Python backend is still on its older version.
    pocket?: ProviderSection<PocketSettings, PocketVoiceConfig>;
  };
  moshi_fields: MoshiFieldMeta[];
  /** Embedding file suffix moshi-server needs next to a voice's audio. */
  moshi_embedding_suffix: string;
};

export type SettingsProvider = keyof TtsConfig["providers"];
export type VoiceProvider = Exclude<SettingsProvider, "playback">;

export type VoicesChange = <C>(provider: VoiceProvider, update: (voices: TtsVoice<C>[]) => TtsVoice<C>[]) => void;

export type PatchResult<S> = { settings: S; changed: boolean; restart_required: boolean };

const json = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
});

export function createTtsSettingsApi(baseUrl: string) {
  const url = (path: string) => `${baseUrl}/v1/tts/admin${path}`;
  const voiceUrl = (provider: VoiceProvider, id: string) =>
    url(`/voices/${provider}/${encodeURIComponent(id)}`);
  return {
    getConfig: async () => {
      const config = await requestJson<TtsConfig>(url("/config"));
      noteDefaultSpeed(config.providers?.playback?.settings.speech_speed);
      return config;
    },
    registerPocketVoice: (body: FormData) =>
      requestJson<TtsVoice<PocketVoiceConfig>>(url("/pocket/voices"), { method: "POST", body }),
    pocketWorkerVoices: () => requestJson<{ voices: PocketWorkerVoice[] }>(url("/pocket/voices")),
    patchSettings: async <S>(provider: SettingsProvider, delta: Partial<S>) => {
      const result = await requestJson<PatchResult<S>>(url(`/settings/${provider}`), json("PATCH", delta));
      if (provider === "playback") noteDefaultSpeed((result.settings as PlaybackSettings).speech_speed);
      return result;
    },
    putVoice: <C>(provider: VoiceProvider, id: string, body: { name?: string; enabled: boolean; config: C }) =>
      requestJson<TtsVoice<C>>(voiceUrl(provider, id), json("PUT", body)),
    deleteVoice: (provider: VoiceProvider, id: string) =>
      requestJson<void>(voiceUrl(provider, id), { method: "DELETE" }),
  };
}

export type TtsSettingsApi = ReturnType<typeof createTtsSettingsApi>;
