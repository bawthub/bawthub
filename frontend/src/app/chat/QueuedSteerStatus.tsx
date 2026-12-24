import { useEffect, useState, type ReactNode } from "react";
import { useQueuedSteers, type QueuedSteer } from "./turns/queuedSteers";
import { STEERING_LABEL } from "./turns/queuedWaitReason";
import { classifyEscalationFailure, type EscalationFailure } from "./turns/steerRefusal";
import { reportStopOutcome, requestTurnStop, selectTurnStopping, useStopRequests } from "./turns/stopTurn";

/** Delay the queued label and actions together. Identity/eligibility changes
 * remount this gate; terminal and error receipts bypass it. Reserve the existing
 * flex slots, keeping hidden actions out of keyboard/AT navigation. */
function DelayedQueuedSteerRow({ children }: { children: ReactNode }) {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setRevealed(true), 1000);
    return () => clearTimeout(timer);
  }, []);
  return <span data-steering-controls className="contents"
    style={{ visibility: revealed ? "visible" : "hidden" }}
    inert={!revealed} aria-hidden={!revealed || undefined}>
    {children}
  </span>;
}

/** TASK-3289: plain status labels (Delivered, Queueing…, failed…) sit inline on
 * the message toolbar row; only the queued state, which carries buttons, keeps
 * its own row. Render once per placement; each instance shows only its own. */
export function QueuedSteerStatus({ messageId, onDelete, placement }: { messageId: string; onDelete?: (id: string) => void; placement?: "row" | "inline" }) {
  const entry = useQueuedSteers((store) => store.messages[messageId]);
  const stopping = useStopRequests(selectTurnStopping(entry?.turnId));
  const [confirmCancel, setConfirmCancel] = useState(false);
  if (!entry) return null;

  async function cancelQueued() {
    const current = useQueuedSteers.getState().messages[messageId];
    if (!current || current.state !== "queued" || !current.canCancel) return;
    if (!confirmCancel) {
      setConfirmCancel(true);
      setTimeout(() => setConfirmCancel(false), 3000);
      return;
    }
    setConfirmCancel(false);
    useQueuedSteers.getState().cancelling(messageId);
    try {
      const response = await fetch("/api/chat/steer/cancel", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ turnId: current.turnId, messageId, botId: current.botId, userId: current.userId }),
      });
      const body = await response.json().catch(() => null) as { ok?: boolean; detail?: string } | null;
      if (!response.ok || body?.ok !== true) throw new Error(body?.detail || `HTTP ${response.status}`);
      useQueuedSteers.getState().lifecycle({ message_id: messageId, bot_id: current.botId, user_id: current.userId, state: "cancelled" });
      onDelete?.(messageId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const store = useQueuedSteers.getState();
      if (detail.includes("steer_already_started")) {
        store.lifecycle({ message_id: messageId, bot_id: current.botId, user_id: current.userId, state: "started" });
      } else {
        store.fail(messageId, detail);
      }
    }
  }

  async function interruptNow() {
    const current = useQueuedSteers.getState().messages[messageId];
    if (!current || current.state !== "queued" || !current.canEscalate) return;
    useQueuedSteers.getState().interrupting(messageId);
    try {
      const response = await fetch("/api/chat/steer/escalate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ turnId: current.turnId, messageId, botId: current.botId, userId: current.userId }),
      });
      if (response.ok) {
        // The bridge emits "started" when its replacement query is accepted.
        useQueuedSteers.getState().lifecycle({ message_id: messageId, bot_id: current.botId, user_id: current.userId, state: "started" });
        return;
      }
      const body = await response.json().catch(() => null) as { detail?: unknown } | null;
      settleFailure(current, classifyEscalationFailure(response.status,
        typeof body?.detail === "string" ? body.detail : `HTTP ${response.status}`));
    } catch (error) {
      settleFailure(current, classifyEscalationFailure(null, error instanceof Error ? error.message : String(error)));
    }
  }

  function settleFailure(current: QueuedSteer, failure: EscalationFailure) {
    const store = useQueuedSteers.getState();
    if (failure.kind === "started") {
      store.lifecycle({ message_id: messageId, bot_id: current.botId, user_id: current.userId, state: "started" });
    } else if (failure.kind === "refused") {
      store.interruptRefused(messageId, failure.reason);
    } else {
      store.fail(messageId, failure.detail);
    }
  }

  async function stopTurn() {
    const current = useQueuedSteers.getState().messages[messageId];
    if (!current) return;
    const outcome = await requestTurnStop({ turnId: current.turnId, botId: current.botId, source: "chat_stop" });
    reportStopOutcome(outcome, { botId: current.botId, turnId: current.turnId });
  }

  const label = entry.state === "sending" ? (entry.priority === "now" ? "Submitting continuation…" : "Queueing…")
    : entry.state === "submitted" ? "Continuation submitted"
    : entry.state === "queued" ? (entry.refusal ?? STEERING_LABEL)
    : entry.state === "cancelling" ? "Cancelling…"
    : entry.state === "cancelled" ? "Cancelled"
    : entry.state === "interrupting" ? "Interrupting…"
    : entry.state === "uncertain" ? `Delivery uncertain: ${entry.error || "check this turn"}`
    : entry.state === "failed" ? "Instruction was not delivered"
    : "Delivered";
  const hasControls = entry.state === "queued" && ((entry.canCancel && !!onDelete) || entry.canEscalate || !!entry.refusal);
  if (placement) {
    const wantsRow = entry.state === "queued";
    if ((placement === "row") !== wantsRow) return null;
    if (placement === "inline") {
      // Errors must stay readable: no truncation; a long one takes its own
      // line above the time and buttons (the row wraps). Short states truncate.
      const isError = entry.state === "uncertain" || entry.state === "failed";
      return isError
        ? <span className="max-w-full basis-[max-content] break-words px-1 text-right text-caption text-amber-200/80" role="status">{label}</span>
        : <span className="min-w-0 truncate px-1 text-caption text-white/70" role="status" title={label}>{label}</span>;
    }
  }
  return (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-2 text-caption text-white/70" role="status">
      {entry.state !== "queued" ? <span>{label}</span> : (
      <DelayedQueuedSteerRow key={JSON.stringify([messageId, entry.turnId, hasControls])}>
      <span>{label}</span>
      {entry.state === "queued" && entry.canCancel && onDelete && (
        <button type="button" onClick={() => void cancelQueued()}
          className="min-h-11 rounded-lg px-3 text-white/80 ring-1 ring-white/30 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80">
          {confirmCancel ? "Confirm cancel" : "Cancel & delete"}
        </button>
      )}
      {entry.state === "queued" && entry.canEscalate && (
        <button type="button" onClick={() => void interruptNow()}
          className="min-h-11 rounded-lg px-3 text-red-200 ring-1 ring-red-300/50 transition-colors hover:bg-red-300/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-300">
          Interrupt now
        </button>
      )}
      {entry.state === "queued" && entry.refusal && (
        <button type="button" onClick={() => void stopTurn()} disabled={stopping}
          className="min-h-11 rounded-lg px-3 text-red-200 ring-1 ring-red-300/50 transition-colors hover:bg-red-300/10 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-300">
          {stopping ? "Stopping…" : "Stop turn"}
        </button>
      )}
      </DelayedQueuedSteerRow>)}
    </div>
  );
}
