/**
 * TASK-3798: "Test microphone" before a call. Opens the mic the call would use,
 * for its meter only: nothing is recorded or sent. Closed on Stop and on leave.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { type CallMic, openCallMic } from "../callMic";

export interface MicTest {
  on: boolean;
  error: string | null;
  level: () => number;
  toggle: () => void;
}

function openError(error: unknown): string {
  return (error as Error)?.name === "NotAllowedError"
    ? "Microphone blocked. Allow it in your browser’s site settings."
    : "Couldn’t open the microphone. Try another one.";
}

export function useMicTest(): MicTest {
  const [on, setOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRef<{ context: AudioContext; mic: CallMic | null } | null>(null);

  const stop = useCallback(() => {
    const was = run.current;
    run.current = null;
    was?.mic?.stop();
    void was?.context.close().catch(() => {});
  }, []);
  useEffect(() => stop, [stop]);

  const start = async () => {
    const mine: { context: AudioContext; mic: CallMic | null } = { context: new AudioContext(), mic: null };
    run.current = mine;
    setError(null);
    setOn(true);
    try {
      const mic = await openCallMic(mine.context, { note: () => {}, onHeadset: () => {} });
      // Stopped while the browser was still asking for the mic.
      if (run.current !== mine) return mic.stop();
      mine.mic = mic;
      await mine.context.resume();
    } catch (e) {
      if (run.current !== mine) return;
      stop();
      setOn(false);
      setError(openError(e));
    }
  };

  return {
    on,
    error,
    level: useCallback(() => run.current?.mic?.level() ?? 0, []),
    toggle: () => {
      if (!on) return void start();
      stop();
      setOn(false);
    },
  };
}
