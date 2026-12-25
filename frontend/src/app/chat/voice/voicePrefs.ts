// Voice on/off is PER BOT (keyed by bot slug) so an agent bot can stay voice-off
// (needed to dispatch) while a chatbot stays voice-on, without re-toggling on
// every switch. Stored as a map, mirroring the per-bot `chat-voice-override`.
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
export { STREAMING_VOICE_PREF_KEY } from "@/lib/streamingVoicePrefKey";
export const OUTPUT_VOLUME_PREF_KEY = ACCOUNT_PREF_KEYS.outputVolume;
