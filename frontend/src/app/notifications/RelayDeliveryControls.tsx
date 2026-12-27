"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, RotateCcw, XCircle } from "lucide-react";
import type { NotificationRelay } from "@/lib/notifications/useNotificationStore";
import { postRelayDeliveryAction, type DeliveryAction } from "./relayDeliveryApi";

const STATUS_COPY = {
  queued: "Waiting to reach the bot",
  sending: "Sending to the bot’s active turn",
  working: "Bot is working in a separate turn",
  handoff: "Handed off · bot is processing separately",
  sent: "Delivered",
  stopped: "Stopped by user after it ran · partial work may have happened",
  uncertain: "Delivery uncertain · the bot may not have received it; not re-sent",
  failed: "Not delivered · automatic retries stopped",
  cancelled: "Cancelled before delivery",
} as const;

/** Actions live in the event log, not the tiny mobile nav ticker. Each button
 * targets exactly the delivery ID in this receipt; late/racing states get a
 * server 409 rather than a second turn. */
export function RelayDeliveryControls({ relay, actionable }: {
  relay: NotificationRelay;
  actionable: boolean;
}) {
  const [pending, setPending] = useState<DeliveryAction | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const retryAt = relay.nextRetryAt ? new Date(relay.nextRetryAt) : null;
  const action = actionable && relay.deliveryId && !outcome
    ? relay.phase === "failed" && relay.retryable ? "retry"
      : relay.phase === "queued" ? "cancel" : null
    : null;

  const submit = async (kind: DeliveryAction) => {
    if (!relay.deliveryId || pending) return;
    setPending(kind);
    setError(null);
    try {
      const result = await postRelayDeliveryAction(relay.deliveryId, kind);
      setOutcome(kind === "retry"
        ? result.status === "QUEUED" ? "Retry queued as a new delivery. Watch for its status above."
          : `Retry already exists (${result.status.toLowerCase()}). Check its receipt above.`
        : "Cancellation confirmed.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not confirm delivery action. Please try again.");
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="mt-2 min-w-0">
      <p className="text-body font-semibold text-white/90">
        {relay.phase === "sent" && relay.deliveryMode === "steer"
          ? "Added to the active turn · reply still in progress"
          : relay.phase === "sent" && relay.deliveryMode === "turn"
            ? "Delivered · bot’s turn completed"
            : relay.phase === "failed" && relay.failedAfterStart
              ? "Delivered, but the bot’s turn failed · automatic retries stopped" : STATUS_COPY[relay.phase]}
      </p>
      {relay.reason && <p className="mt-1 break-words text-body leading-relaxed text-white/75">Reason: {relay.reason}</p>}
      {relay.phase === "queued" && relay.attemptCount !== undefined && relay.attemptCount > 1 &&
        <p className="mt-1 text-caption text-white/70">Attempt {relay.attemptCount}</p>}
      {relay.phase === "queued" && retryAt && Number.isFinite(retryAt.getTime()) &&
        <p className="mt-1 text-caption text-white/70">Automatic retry scheduled: {retryAt.toLocaleTimeString()}</p>}
      {action === "retry" && (
        <p className="mt-1 text-caption leading-relaxed text-amber-100/90">
          Starts a new delivery. The failed attempt may have already run some tools.
        </p>
      )}
      {relay.phase === "failed" && !relay.retryable &&
        <p className="mt-1 text-caption leading-relaxed text-amber-100/90">
          Retry isn’t available for this delivery. Send a new message instead.
        </p>}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {action === "retry" && (
          <button type="button" onClick={() => void submit("retry")} disabled={pending !== null}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-sky-400/20 px-3 text-body font-semibold text-sky-100 hover:bg-sky-400/30 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300">
            <RotateCcw className="h-4 w-4" />{pending === "retry" ? "Requesting…" : "Retry delivery"}
          </button>
        )}
        {action === "cancel" && (
          <button type="button" onClick={() => void submit("cancel")} disabled={pending !== null}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-white/10 px-3 text-body font-medium text-white/90 hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300">
            <XCircle className="h-4 w-4" />{pending === "cancel" ? "Cancelling…" : "Cancel queued"}
          </button>
        )}
        <Link to={`/chat/${encodeURIComponent(relay.to)}`}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-body text-white/80 hover:bg-white/10 hover:text-white/95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300">
          Open chat <ArrowUpRight className="h-4 w-4" />
        </Link>
      </div>
      {(error || outcome) && <p role="status" className={`mt-2 break-words text-caption leading-relaxed ${error ? "text-red-200" : "text-emerald-200"}`}>
        {error ?? outcome}
      </p>}
    </div>
  );
}
