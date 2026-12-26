import type { DeliverySettler } from "./deliveryOutcome";
import type { ActiveStream } from "./streamTypes";

/** One send in flight, as the code that reads its response sees it. */
export interface StreamRun {
  /** Slot in the provider: the user message for agent bots, the bot otherwise. */
  key: string;
  botId: string;
  userMessageId: string;
  assistantMessageId: string;
  isAgentBot: boolean;
  /** A freeze or hold counts as refused (see StartStreamParams). */
  refuseOnGate: boolean;
  /** False once this send was stopped, replaced or retired. */
  isCurrent: () => boolean;
  /** Change the stream; does nothing once it is no longer current. */
  update: (updater: (prev: ActiveStream) => ActiveStream) => void;
  /** The server took the message: leave "admitting". */
  promote: () => void;
  /** Remove the stream; its answer will arrive on another connection. */
  remove: () => void;
  /** Lets the provider write out buffered text before it saves a partial reply. */
  onFlush: (flush: () => void) => void;
  /** The one delivery outcome, then the one end-of-body outcome. */
  settle: DeliverySettler;
  finish: DeliverySettler;
  /** TASK-3888: refused inside an accepted stream; nothing was saved or run. */
  onRefused?: (error: Error) => void;
}

/** End a run with an error the user sees on the message. */
export function failRun(run: StreamRun, message: string): void {
  run.settle({ ok: false, error: message });
  run.finish({ ok: false, error: message });
  run.update((prev) => ({ ...prev, status: "error", error: message }));
}
