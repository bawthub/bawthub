/**
 * TASK-4742: who speaks on this call, Narrator or the bot itself, and changing
 * it while the call runs. A choice holds for this call and this bot only; it is
 * never saved.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ClientVoiceEvent, ServerVoiceEvent } from "@/lib/wire/voice";
import { useVoiceCallControls } from "./voiceCallControls";

/** The voice server answers within its CONNECT_SEC (7 s). */
const ANSWER_MS = 8_000;

type Told = Extract<ServerVoiceEvent, { type: "bawthub.narrator" }>;

export function useCallNarrator(send: (event: ClientVoiceEvent) => void) {
  /** What the user asked for in this call; null follows the bot's own setting. */
  const chosen = useRef<boolean | null>(null);
  const asked = useRef<{ on: boolean; settle: (error?: string) => void } | null>(null);

  const forget = useCallback((why: string) => {
    chosen.current = null;
    asked.current?.settle(why);
  }, []);
  useEffect(() => () => forget("The call ended."), [forget]);

  return useMemo(() => ({
    /** Resolves once the voice server says it is so. */
    set: (on: boolean) => {
      asked.current?.settle("Something else was chosen first.");
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => asked.current?.settle("The voice server didn't answer."), ANSWER_MS);
        asked.current = {
          on,
          settle: (error) => {
            clearTimeout(timer);
            asked.current = null;
            if (error) reject(new Error(error));
            else resolve();
          },
        };
        send({ type: "session.update", session: { allow_recording: false, narrator: on } });
      });
    },
    told: ({ on, error }: Told) => {
      useVoiceCallControls.setState({ narrator: on });
      if (asked.current && error) asked.current.settle(error);
      else if (asked.current?.on === on) {
        chosen.current = on;
        asked.current.settle();
      } else if (!asked.current && chosen.current !== on) chosen.current = null; // the call couldn't keep to it
    },
    /** A connection begins: what it is told of the choice. The server says when Narrator is on. */
    connecting: () => {
      useVoiceCallControls.setState({ narrator: null });
      return chosen.current;
    },
    dropped: () => asked.current?.settle("The call lost its connection."),
    /** The call moved here from another window, with who spoke there. */
    resume: (on: boolean | null | undefined) => { chosen.current = on ?? null; },
    /** The call ended or went on with another bot. */
    forget,
  }), [send, forget]);
}
