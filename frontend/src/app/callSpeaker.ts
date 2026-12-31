/**
 * TASK-4742: who speaks on this call, and changing
 * it while the call runs. Here a choice holds for this call and this bot;
 * saveCallSpeaker keeps it for the bot's next ones.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ClientVoiceEvent, ServerVoiceEvent, Speaker } from "@/lib/wire/voice";
import { useVoiceCallControls } from "./voiceCallControls";

/** The bot's own voice is only confirmed once it has taken over, after the line being said. */
const ANSWER_MS = 60_000;

type Told = Extract<ServerVoiceEvent, { type: "bawthub.speaker" }>;

export function useCallSpeaker(send: (event: ClientVoiceEvent) => void) {
  /** What the user asked for in this call; null follows the bot's own setting. */
  const chosen = useRef<Speaker | null>(null);
  const asked = useRef<{ speaker: Speaker; settle: (error?: string) => void } | null>(null);

  const forget = useCallback((why: string) => {
    chosen.current = null;
    asked.current?.settle(why);
  }, []);
  useEffect(() => () => forget("The call ended."), [forget]);

  return useMemo(() => ({
    /** Resolves once the voice server says it is so. */
    set: (speaker: Speaker) => {
      asked.current?.settle("Something else was chosen first.");
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => asked.current?.settle("The voice server didn't answer."), ANSWER_MS);
        asked.current = {
          speaker,
          settle: (error) => {
            clearTimeout(timer);
            asked.current = null;
            if (error) reject(new Error(error));
            else resolve();
          },
        };
        send({ type: "session.update", session: { allow_recording: false, speaker } });
      });
    },
    told: ({ speaker, error }: Told) => {
      useVoiceCallControls.setState({ speaker });
      if (asked.current && error) asked.current.settle(error);
      else if (asked.current?.speaker === speaker) {
        chosen.current = speaker;
        asked.current.settle();
      } else if (!asked.current && chosen.current !== speaker) chosen.current = null; // the call couldn't keep to it
    },
    /** A connection begins: what it is told of the choice. The server says when it isn't the bot itself. */
    connecting: () => {
      useVoiceCallControls.setState({ speaker: null });
      return chosen.current;
    },
    dropped: () => asked.current?.settle("The call lost its connection."),
    /** The call moved here from another window, with who spoke there. */
    resume: (speaker: Speaker | null | undefined) => { chosen.current = speaker ?? null; },
    /** The call ended or went on with another bot. */
    forget,
  }), [send, forget]);
}
