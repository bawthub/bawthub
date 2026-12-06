"use client";

/**
 * TASK-2869: the call bar on pages with no chat pane. The call engine already
 * lives in the app shell, so a call survives navigation; this keeps its bar on
 * screen too. A mounted chat pane registers itself and owns the bar instead.
 */
import { VoiceCallBar } from "./chat/VoiceCallBar";
import { useVoiceCallControls } from "./voiceCallControls";

export function GlobalVoiceCallBar() {
  const hasPane = useVoiceCallControls((s) => s.panes.length > 0);
  if (hasPane) return null;
  return (
    <div
      data-testid="global-call-bar-room"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40"
      style={{ top: "calc(var(--app-nav-height, 56px) + var(--app-secondary-nav-height, 0px))" }}
    >
      <VoiceCallBar />
    </div>
  );
}
