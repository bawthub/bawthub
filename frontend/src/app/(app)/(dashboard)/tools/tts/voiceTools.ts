import { VOICE_CLONING_ANCHOR } from "@/app/voiceCloning/cloningApi";

/** The Engine settings window's tabs. */
export type EngineTab = "moshi" | "pocket" | "azure" | "grok";
export const ENGINE_TABS: readonly EngineTab[] = ["moshi", "pocket", "azure", "grok"];
/** The windows the Voices page opens over itself. */
export type VoiceWindow = "studio" | "playback" | "engine";
/** What an address can ask for: a window, or Engine settings on one tab (TASK-4958). */
export type VoiceRequest = VoiceWindow | EngineTab;
const REQUESTS: readonly VoiceRequest[] = ["studio", "playback", "engine", ...ENGINE_TABS];

export const tabOf = (request: VoiceRequest | null): EngineTab | null =>
  ENGINE_TABS.find((tab) => tab === request) ?? null;
export const windowOf = (request: VoiceRequest): VoiceWindow =>
  tabOf(request) ? "engine" : request as VoiceWindow;

/** What an address asks for: ?tool= (the chat menu's links) or #voice-cloning (Add voice's "Turn on voice cloning"). */
export function requestedTool(params: URLSearchParams, hash: string): VoiceRequest | null {
  const param = params.get("tool");
  if (REQUESTS.includes(param as VoiceRequest)) return param as VoiceRequest;
  return hash === `#${VOICE_CLONING_ANCHOR}` ? "pocket" : null;
}
