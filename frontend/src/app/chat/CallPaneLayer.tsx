/**
 * TASK-3047: what the call adds to a chat pane, now that the call bar is gone.
 * Every pane registers itself (TASK-2869). In the call's own chat, the live
 * avatar (TASK-2870) docks above the composer and a dropped utterance
 * (TASK-3031) shows there with Send anyway. Everything else lives in the
 * composer (TASK-3046), the transcript (TASK-3044) or the follower card.
 */
import { lazy, Suspense, useEffect, useRef } from "react";
import { CallLayer } from "./CallLayer";
import { useCallBarClearance } from "./callBarClearance";
import { useVoiceCallControls } from "../voiceCallControls";
import { useCallPopout } from "./callPopout";
import { useLiveAvatarEnabled } from "../avatar/live/useLiveAvatarPrefs";
import { useLiveAvatarAvailable } from "../avatar/live/useLiveAvatarAvailable";
import { DroppedUtterance } from "./CallDroppedUtterance";

const LiveAvatarDock = lazy(() => import("../avatar/live/LiveAvatarOverlay"));

export function CallPaneLayer({ bottomOffset = 0, botId }: { bottomOffset?: number; botId?: string | null }) {
  const controls = useVoiceCallControls((s) => s.controls);
  const registerPane = useVoiceCallControls((s) => s.registerPane);
  useEffect(() => (botId ? registerPane(botId) : undefined), [botId, registerPane]);
  const avatarSaved = useLiveAvatarEnabled(controls?.callBot);
  const avatarAvailable = useLiveAvatarAvailable();
  const live = useVoiceCallControls((s) => s.liveUserText);
  const pending = useVoiceCallControls((s) => s.pendingSubmit);
  const dropped = useVoiceCallControls((s) => s.droppedUtterance);
  const popped = useCallPopout((s) => !!s.win);
  const rootRef = useRef<HTMLDivElement>(null);
  const here = !!botId && !!controls?.inCall && controls.callBot === botId && !popped;
  const docked = here && avatarAvailable && avatarSaved;
  const caption = here && !!dropped && !pending && !live;
  const show = docked || caption;
  useCallBarClearance(rootRef, show ? botId ?? null : null, bottomOffset, show);
  if (!show || !controls) return null;
  return (
    <CallLayer bottomOffset={bottomOffset}>
      <div ref={rootRef} data-testid="call-overlay" style={{ bottom: bottomOffset }} className="pointer-events-none absolute inset-x-0 mx-auto flex w-[min(48rem,100%)] flex-col">
        {docked && (
          <Suspense fallback={null}>
            <LiveAvatarDock key={controls.callBot} bot={controls.callBot ?? ""} />
          </Suspense>
        )}
        {caption && dropped && (
          <div data-testid="call-caption-anchor" className="pointer-events-none flex">
            <DroppedUtterance controls={controls} text={dropped} />
          </div>
        )}
      </div>
    </CallLayer>
  );
}
