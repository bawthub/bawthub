import { Send } from "lucide-react";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";

/** TASK-3031: the cleanup pass judged these words noise, so they weren't sent. */
export function DroppedUtterance({ controls, text }: { controls: VoiceCallControls; text: string }) {
  const sendAnyway = () => {
    if (controls.sendText(text)) useVoiceCallControls.getState().setDroppedUtterance(null);
  };
  return (
    <div
      data-testid="call-dropped"
      onPointerDown={(e) => e.stopPropagation()}
      className="pointer-events-auto flex w-full flex-wrap items-center gap-2 rounded-2xl border border-white/15 bg-slate-900/95 px-4 py-2 text-white shadow-lg backdrop-blur-md"
    >
      <p aria-live="polite" className="min-w-0 flex-1 break-words text-caption text-white/70">Not sent: “{text}”</p>
      <button
        type="button"
        onClick={sendAnyway}
        title="Send anyway"
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-sky-500/30 px-3 text-body font-medium text-sky-50 transition hover:bg-sky-500/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
      >
        <Send aria-hidden="true" className="h-5 w-5" /> Send anyway
      </button>
    </div>
  );
}
