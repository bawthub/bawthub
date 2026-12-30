/**
 * TASK-4241: a live call goes on with another bot, asked for in the call.
 *
 * The voice server asks first (`call_switch_prepare`): the page answers with the
 * new bot's voice and the private conversation it has open, if any. Then the
 * server moves the call and says so (`call_switched`).
 */
import { useCallback, useEffect, useRef } from "react";
import { emitAppEvent } from "@/lib/appEvents";
import type { ClientVoiceEvent } from "@/lib/wire/voice";
import { privateThreadOnScreen, useVoiceCallControls } from "./voiceCallControls";

/** The bot a call can move to, once its voice is known. */
export interface NextCallBot {
  bot: string;
  voice: string | null;
  voiceName: string | undefined;
  /** Its own speech speed; null follows the voice's. */
  speed: number | null;
}

interface Answered {
  id: string;
  bot: string;
  voice: string | null;
  speed: number | null;
  thread: string | null;
}

export function useCallSwitch(next: NextCallBot | null, send: (event: ClientVoiceEvent) => void) {
  const asked = useVoiceCallControls((st) => st.callSwitch);
  const answered = useRef<Answered | null>(null);
  useEffect(() => {
    if (!asked || !next || next.bot !== asked.bot || answered.current?.id === asked.id) return;
    const thread = privateThreadOnScreen(asked.bot);
    answered.current = { ...asked, voice: next.voice, speed: next.speed, thread };
    send({ type: "bawthub.call_switch_ready", switch_id: asked.id, voice: next.voice, bot_speed: next.speed, session_id: thread });
  }, [asked, next, send]);

  /** The call moved: what this page answered, once. */
  return useCallback((id: string): Answered | null => {
    const done = answered.current?.id === id ? answered.current : null;
    answered.current = null;
    useVoiceCallControls.setState({ callSwitch: null });
    return done;
  }, []);
}

/** Open the chat of the bot that has the call now (useChatFollowsCall). */
export function showCallMoved(bot: string, from: string | null): void {
  emitAppEvent("app:call-moved", { botId: bot, from });
}
