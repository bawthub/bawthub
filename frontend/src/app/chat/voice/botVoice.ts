/**
 * The voice a bot speaks with (TASK-1702). llm-bawt resolves it once
 * (bot default_voice ?? global default_voice) and returns it on /v1/bots as
 * `effective_voice`; a pick by someone who can't edit bots sits on top
 * of that in useChatVoiceControls. Null means no voice: callers show voice as
 * unavailable and never substitute one.
 */
import type { BotRecord } from "@/lib/useBots";

export type BotVoiceSource = "bot" | "global";

export interface BotVoice {
  voice: string | null;
  source: BotVoiceSource | null;
}

export function botVoice(bot: BotRecord | null | undefined): BotVoice {
  if (!bot) return { voice: null, source: null };
  // An llm-bawt from before TASK-1702 omits effective_voice entirely; fall
  // back to the bot's own column there, never to any other voice.
  if (bot.effective_voice === undefined) {
    const own = bot.default_voice?.trim() || null;
    return { voice: own, source: own ? "bot" : null };
  }
  const voice = bot.effective_voice?.trim() || null;
  return { voice, source: voice ? (bot.effective_voice_source ?? null) : null };
}

/** Effective voice for a chat. Never substitute a default while either input is loading. */
export function chatVoiceId(override: string | null, base: string | null, loading = false): string | null {
  return loading ? null : override ?? base;
}
