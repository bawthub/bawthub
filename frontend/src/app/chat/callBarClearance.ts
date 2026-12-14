/** TASK-3044: while the call bar sits in the lower half of a pane, the end of
 *  that bot's transcript (the live utterance, its buttons, the reply's Stop)
 *  must clear it. Measured from the bar's real box on size changes only (no
 *  polling) and published to the call store; MessageList pads its end by it. */
import { useLayoutEffect, useRef, type RefObject } from "react";
import { useVoiceCallControls } from "../voiceCallControls";

/** px of the list the bar covers: the room ends 8px above the pane (CallLayer
 *  anchor bottom-2) and the list ends where the composer stack starts. */
export function barClearancePx(barTop: number, roomBottom: number, bottomOffset: number): number {
  return Math.max(0, Math.ceil(roomBottom + 8 - bottomOffset - barTop + 8));
}

export function useCallBarClearance(rootRef: RefObject<HTMLElement | null>, bot: string | null, bottomOffset: number, pos: unknown) {
  const setClearance = useVoiceCallControls((s) => s.setCallBarClearance);
  const offsetRef = useRef(bottomOffset);
  const measureRef = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    offsetRef.current = bottomOffset;
    measureRef.current();
  }, [bottomOffset, pos]);
  useLayoutEffect(() => {
    const bar = rootRef.current;
    const room = bar?.parentElement;
    if (!bot || !bar || !room) return;
    const measure = () => {
      // TASK-3211: an empty bar (avatar still hidden or failed) covers nothing.
      const box = bar.getBoundingClientRect();
      const px = box.height < 1 ? 0 : barClearancePx(box.top, room.getBoundingClientRect().bottom, offsetRef.current);
      setClearance({ bot, px });
    };
    measureRef.current = measure;
    measure();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    ro?.observe(bar);
    ro?.observe(room);
    return () => {
      ro?.disconnect();
      measureRef.current = () => {};
      if (useVoiceCallControls.getState().callBarClearance?.bot === bot) setClearance(null);
    };
  }, [bot, rootRef, setClearance]);
}
