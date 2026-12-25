// Shared by the client and the server preference route (the server image only
// copies server/ and src/lib/), so it lives here rather than in app/chat/voice.
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
export const STREAMING_VOICE_PREF_KEY = ACCOUNT_PREF_KEYS.streamingVoice;
