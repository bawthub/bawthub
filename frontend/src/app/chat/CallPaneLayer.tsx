/**
 * TASK-3047: what the call adds to a chat pane, now that the call bar is gone.
 * Every pane registers itself (TASK-2869). In the call's own chat, a dropped
 * utterance (TASK-3031) shows above the composer with Send anyway. Everything
 * else lives in the composer (TASK-3046), the transcript (TASK-3044) or the
 * follower card.
 */
import { useEffect, useRef } from "react";
import { CallLayer } from "./CallLayer";
import { useCallBarClearance } from "./callBarClearance";
import { useVoiceCallControls } from "../voiceCallControls";
import { useComposerPresence } from "./callComposerPresence";
import { useCallPopout } from "./callPopout";
import { DroppedUtterance } from "./CallDroppedUtterance";

export function CallPaneLayer({ bottomOffset = 0, botId }: { bottomOffset?: number; botId?: string | null }) {
  const controls = useVoiceCallControls((s) => s.controls);
  const registerPane = useVoiceCallControls((s) => s.registerPane);
  useEffect(() => (botId ? registerPane(botId) : undefined), [botId, registerPane]);
  const live = useVoiceCallControls((s) => s.liveUserText);
  const pending = useVoiceCallControls((s) => s.pendingSubmit);
  const dropped = useVoiceCallControls((s) => s.droppedUtterance);
  const popped = useCallPopout((s) => !!s.win);
  const rootRef = useRef<HTMLDivElement>(null);
  const here = !!botId && !!controls?.inCall && controls.callBot === botId && !popped;
  // A dialog over the chat covers this too; it comes back when the dialog closes.
  const covered = useComposerPresence((s) => s.covered);
  const show = here && !!dropped && !pending && !live && !covered;
  useCallBarClearance(rootRef, show ? botId : null, bottomOffset, show);
  if (!show) return null;
  return (
    <CallLayer bottomOffset={bottomOffset}>
      <div ref={rootRef} data-testid="call-overlay" style={{ bottom: bottomOffset }} className="pointer-events-none absolute inset-x-0 mx-auto flex w-[min(48rem,100%)] flex-col">
        <div data-testid="call-caption-anchor" className="pointer-events-none flex">
          <DroppedUtterance controls={controls} text={dropped} />
        </div>
      </div>
    </CallLayer>
  );
}
