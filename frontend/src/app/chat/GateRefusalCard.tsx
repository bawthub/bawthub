import { useState } from "react";
import { Snowflake } from "lucide-react";
import { currentFreezeStatus, useSystemFreeze } from "@/lib/systemFreezeApi";
import { gateRefusalNotice, type SystemFreeze } from "@/lib/systemGate";
import type { RefusedMessage } from "./messageTypes";
import { refusedMessageAction } from "./stream/gateNotice";

/** A freeze owner as people read it: an ops job's freeze names the job. */
export function freezeOwnerLabel(actor: string): string {
  const job = /^ops:job-([0-9a-f]{8})[0-9a-f]*$/i.exec(actor);
  return job ? `ops job ${job[1]}` : actor;
}

/** The live freeze this refusal came from: the one with its reason, else the soonest to lapse. */
export function refusingFreeze(freezes: readonly SystemFreeze[], reason: string | null): SystemFreeze | null {
  return freezes.find((freeze) => freeze.reason === reason) ?? freezes[0] ?? null;
}

function clock(at: Date): string {
  return at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/**
 * The refusal shown in place on a refused user message (TASK-2853): who froze
 * the system, until when, and under a freeze a Send anyway that delivers this
 * one message past it. A hold names what holds it and offers Send when it
 * lifts, which queues the message as an ordinary held delivery.
 */
export function GateRefusalCard({ messageId, refused }: { messageId: string; refused: RefusedMessage }) {
  const { botId, refusal, standalone } = refused;
  const frozen = refusal.code === "system_frozen";
  const status = currentFreezeStatus(useSystemFreeze());
  const freeze = frozen ? refusingFreeze(status?.freezes ?? [], refusal.reason) : null;
  const [sending, setSending] = useState(false);
  const action = refusedMessageAction(botId, messageId, refusal);
  const until = refusal.until ?? (freeze ? new Date(freeze.expiresAt) : null);
  const facts = frozen
    ? [freeze ? `Frozen by ${freezeOwnerLabel(freeze.actor)}` : "Frozen", until ? `until ${clock(until)}` : null]
    : [refusal.reason ? `Held for ${refusal.reason}` : "Held", "try again shortly"];
  return (
    <div
      role="status"
      data-testid="gate-refusal-card"
      className="mt-1.5 ml-auto w-fit max-w-full rounded-lg border border-amber-300/35 bg-amber-950/40 px-2.5 py-2 text-left text-caption text-amber-50"
    >
      <div className="flex items-start gap-1.5">
        <Snowflake className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-200" aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-semibold">Not delivered</p>
          {standalone ? <p className="mt-0.5 break-words [overflow-wrap:anywhere]">{gateRefusalNotice(refusal, clock)}</p> : null}
          <p className="mt-0.5 text-amber-100/75">{facts.filter(Boolean).join(" · ")}</p>
        </div>
      </div>
      {action ? (
        <button
          type="button"
          disabled={sending}
          onClick={() => { setSending(true); action.onClick?.(); }}
          className="mt-2 min-h-9 rounded-md border border-amber-200/50 bg-amber-300/15 px-3 py-1 font-semibold text-amber-50 transition-colors hover:bg-amber-300/25 disabled:opacity-60"
        >
          {action.label}
        </button>
      ) : null}
    </div>
  );
}
