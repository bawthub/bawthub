/**
 * Authoritative delivery outcome for one `startStream` request.
 *
 * `startStream` resolves once HTTP headers arrive and reads the body
 * detached, so its promise alone doesn't prove the message landed: a bad
 * queued ACK or a body read error can still fail it afterwards. Callers that
 * must report "sent" (e.g. `/msg`) pass `onDelivery` and get exactly one
 * outcome:
 *  - `queued`:   the backend durably queued it (valid queued/in-flight ACK);
 *  - `admitted`: the turn started (turn_start or the first real body event);
 *  - `complete`: the stream finished without either signal arriving first;
 *  - failure:    start error, invalid ACK, body error, abort or supersede.
 * Ordinary composers don't pass it and never wait on it.
 */

export type DeliveryOutcome =
  /** `joined`: queued as part of the message already waiting (TASK-4901). */
  | { ok: true; kind: "queued" | "admitted" | "complete"; joined?: true }
  | { ok: false; error: string };

export type DeliverySettler = (outcome: DeliveryOutcome) => void;

/** Wrap a callback so only the first outcome is reported. */
export function settleOnce(onDelivery?: DeliverySettler): DeliverySettler & { settled: () => boolean } {
  let done = false;
  const settle = ((outcome: DeliveryOutcome) => {
    if (done) return;
    done = true;
    onDelivery?.(outcome);
  }) as DeliverySettler & { settled: () => boolean };
  settle.settled = () => done;
  return settle;
}

export const UNCONFIRMED_DELIVERY = "Delivery ended without confirmation";
