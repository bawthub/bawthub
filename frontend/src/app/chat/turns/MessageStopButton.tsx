import { Loader2, Square } from "lucide-react";
import { selectMessageStopping, useStopRequests } from "./stopTurn";

/** Per-message Stop icon; spins while a Stop for this message's turn is in
 * flight, or for the bot when the message's turn is not known. */
export function MessageStopButton({ botId, turnId, onAbort, className }: {
  botId: string | undefined;
  turnId?: string | null;
  onAbort: () => void;
  className: string;
}) {
  const stopping = useStopRequests(selectMessageStopping(botId, turnId));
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
