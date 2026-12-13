import { Loader2, Square } from "lucide-react";
import { selectMessageStopping, useStopRequests } from "./stopTurn";
import { composerOnScreen, useComposerPresence } from "../callComposerPresence";

/** Per-message Stop icon; spins while a Stop for this message's turn is in
 * flight, or for the bot when the message's turn is not known. */
export function MessageStopButton({ botId, turnId, onAbort, className }: {
  botId: string | undefined;
  turnId?: string | null;
  onAbort: () => void;
  className: string;
}) {
  const stopping = useStopRequests(selectMessageStopping(botId, turnId));
  // TASK-3130: the composer row's red Stop covers a streaming turn, so this
  // per-message Stop shows only where this bot's composer is not on screen.
  // The invisible placeholder keeps the row's slot so nothing shifts.
  const composerShown = useComposerPresence((s) => composerOnScreen(s.visible, botId, s.covered));
  if (composerShown) return <span aria-hidden="true" className={`${className} invisible`} />;
  return <MessageStopButtonView stopping={stopping} onAbort={onAbort} className={className} />;
}

export function MessageStopButtonView({ stopping, onAbort, className }: {
  stopping: boolean;
  onAbort: () => void;
  className: string;
}) {
  return (
    <button
      type="button"
      onClick={onAbort}
      disabled={stopping}
      aria-busy={stopping}
      aria-label={stopping ? "Stopping this turn" : "Stop this turn"}
      className={`${className} disabled:cursor-wait`}
      title={stopping ? "Stopping…" : "Stop this turn"}
    >
      {stopping
        ? <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin motion-reduce:animate-none" />
        : <Square aria-hidden="true" className="h-3 w-3 fill-current" />}
    </button>
  );
}
