import { Phone } from "lucide-react";
import { useVoiceCallControls } from "../voiceCallControls";

/** Whose call holds the job, as far as this browser knows: its own, in any of
 * its tabs. A call on another device reads as "a call" (the job doesn't say whose). */
export function useCallWaitText(): string {
  const mine = useVoiceCallControls((s) => s.controls?.inCall === true);
  return mine ? "Waiting for you to hang up" : "Waiting for a call to end";
}

/** TASK-5102: a job held by a live call says so in its own color, so it stands
 * out from the yellow banner. No taller than the text line it sits on. */
export function CallWaitChip() {
  const text = useCallWaitText();
  return (
    <span data-call-wait="" className="inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-fuchsia-600 px-2 text-label font-medium leading-none text-white ring-1 ring-inset ring-white/35">
      <Phone aria-hidden="true" className="h-3 w-3 shrink-0" />
      {text}
    </span>
  );
}
