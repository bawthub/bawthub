import { VOICE_CLONING_ANCHOR } from "@/app/voiceCloning/cloningApi";

/** The windows the Voices page opens over itself. */
export type VoiceTool = "studio" | "playback" | "engine" | "moshi" | "pocket" | "azure" | "grok";
const TOOLS: readonly VoiceTool[] = ["studio", "playback", "engine", "moshi", "pocket", "azure", "grok"];

/** The window an address asks for: ?tool= (the chat menu's links) or #voice-cloning (Add voice's "Turn on voice cloning"). */
export function requestedTool(params: URLSearchParams, hash: string): VoiceTool | null {
  const param = params.get("tool");
  if (TOOLS.includes(param as VoiceTool)) return param as VoiceTool;
  return hash === `#${VOICE_CLONING_ANCHOR}` ? "pocket" : null;
}
