import { useEffect, type RefObject } from "react";
import { useVoiceCallControls } from "../voiceCallControls";
import { useCallLight } from "./callLight";

/** This chat's call as its composer shows it. */
export function useComposerCall(botId: string, draft: string, textareaRef: RefObject<HTMLTextAreaElement | null>) {
  const callActive = useVoiceCallControls((s) => (s.ending ? s.ending.controls.callBot : s.controls?.inCall && s.controls.callBot) === botId);
  // TASK-3046: the call's state shows as the composer's light and placeholder.
  const call = useCallLight(botId);
  // TASK-2995: while a call writes into the draft, keep its newest words in
  // view once the box reaches its max height. Scroll after layout, since
  // field-sizing grows the box in the same frame the value lands.
  useEffect(() => {
    const el = textareaRef.current;
    if (!callActive || !el || document.activeElement === el) return;
    const raf = requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
    return () => cancelAnimationFrame(raf);
  }, [callActive, draft, textareaRef]);
  return { callActive, call };
}
