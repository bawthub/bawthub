/**
 * Shared vocabulary for `/api/chat/steer` outcomes (TASK-1160).
 *
 * `next` queues for the next tool boundary without interrupting; `now`
 * interrupts the running model call and continues the same SDK session.
 */
import { refusalFromDetail, type GateRefusal } from "@/lib/systemGate";
export type SteerPriority = "now" | "next";

/** What a failed steer means for the turn, from the user's point of view. */
export type SteerFailureOutcome =
  /** The turn finished before the steer landed; nothing was delivered. */
  | "ended"
  /** Refused before delivery; the turn is untouched. */
  | "rejected"
  /** Timed out or lost mid-flight; the bridge may or may not have acted. */
  | "uncertain";

// 409 details that mean the target run is gone (llm-bawt service/routes/chat.py).
// `run_finishing` (TASK-1344): the run's final result is out; it takes no more steers.
const ENDED_DETAILS = new Set(["no_active_run", "active_run_mismatch", "run_finishing", "Turn is no longer active"]);

export class SteerRequestError extends Error {
  /** HTTP status, or null when the request never got a response. */
  readonly status: number | null;
  readonly detail: string;
  /** `lookup` failures happen before any steer request is sent. */
  readonly stage: "lookup" | "delivery";

  constructor(status: number | null, detail: string, stage: "lookup" | "delivery" = "delivery") {
    super(status === 409 && detail === "session_unavailable"
      ? "The running turn's conversation could not be verified. Wait for it to finish or select the conversation before trying again."
      : status === 409 && detail === "active_run_mismatch"
        ? (stage === "delivery"
          ? "The active reply changed while sending. Delivery is unconfirmed; your message has been kept."
          : "The original reply is no longer available for this continuation.")
        : detail);
    this.name = "SteerRequestError";
    this.status = status;
    this.detail = detail;
    this.stage = stage;
  }

  /** A system freeze or hold refused the steer before any bridge RPC (TASK-1233). */
  get refusal(): GateRefusal | null {
    return refusalFromDetail(this.status, this.detail);
  }

  get outcome(): SteerFailureOutcome {
    // Do not turn a run-identity race into a fresh-UUID resend. A lifecycle
    // receipt may still confirm delivery; keep the original message meanwhile.
    if (this.stage === "delivery" && this.status === 409 && this.detail === "active_run_mismatch") return "uncertain";
    if (this.status === 409 && ENDED_DETAILS.has(this.detail)) return "ended";
    if (this.refusal) return "rejected";
    if (this.stage === "lookup") return "rejected";
    // Interrupt/query timeouts surface as 502/504; a lost connection has no
    // status. Neither proves the bridge did nothing, so never claim it did.
    if (this.status === 503 && this.detail === "Agent bridge unavailable") return "rejected";
    if (this.status === null || this.status >= 500) return "uncertain";
    return "rejected";
  }
}
