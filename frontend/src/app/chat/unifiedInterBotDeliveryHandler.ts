import { notify } from "@/lib/notifications/notify";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { BOT_RELAY_PULSE_MS, useBotRelayPulses } from "../notifications/useBotRelayPulses";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";
import { applyHeldLifecycle } from "./turns/heldBotMessages";
import { applySendNowLifecycle } from "./turns/sendNowClicks";
import { applyStartingLifecycle, useStartingOrdinaryTurns } from "./turns/startingQueuedTurns";
import { normalizeHistoryAttachments } from "./history/normalize";
import { absorbJoined } from "./turns/joinedMessages";
import { parseWaitReason } from "./turns/queuedWaitReason";
import { isModelFailureReason } from "./modelFailure";
import type { RelayPhase } from "@/lib/notifications/useNotificationStore";
import type { InterBotDeliveryEvent } from "./unifiedEventTypes";
import { emitAppEvent } from "@/lib/appEvents";
import { senderKind, senderName } from "@/lib/bots/senderName";

const RELAY_PHASE: Record<InterBotDeliveryEvent["status"], RelayPhase> = {
  QUEUED: "queued",
  // STEERING: still in transit, waiting for the target's next tool boundary.
  STEERING: "sending",
  // DISPATCHING: handed over — the target is running a turn for it, and
  // DELIVERED only arrives when that turn completes (can be many minutes).
  DISPATCHING: "working",
  DELIVERED: "sent",
  FAILED: "failed",
  CANCELLED: "cancelled",
};

// An in-flight relay holds its pill on screen until the ✓/✕ lands in place;
// a steer can wait minutes for the target's next tool boundary. Bounded, not
// sticky, so a delivery that never resolves can't pin the stack (the event log
// keeps it). Terminal phases use the normal tone lifetimes.
export const RELAY_IN_FLIGHT_MS = 120_000;

// Queued can sit until the target goes idle — unbounded. The pill says
// "Queued", visibly counts down and leaves; when the delivery actually plays
// (STEERING/DISPATCHING), the dedupe key finds no live notice and the pill
// returns in its new phase.
export const RELAY_QUEUED_MS = 12_000;

// Requeue heartbeats must not look like duplicate messages. Keep meaningful
// transitions (including a changed error/attempt), not repeated identical states.
// Retry timestamps alone are deliberately excluded: they move on every requeue.
const MAX_TRACKED_DELIVERIES = 200;
const lastShownStatus = new Map<string, string>();
// TASK-1300: events are published asynchronously, so one row's events can
// arrive out of commit order. The row revision says which is newer.
const lastShownRevision = new Map<string, number>();

function remember<V>(map: Map<string, V>, deliveryId: string, value: V): void {
  map.delete(deliveryId);
  map.set(deliveryId, value);
  if (map.size > MAX_TRACKED_DELIVERIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function isRepeat(deliveryId: string, status: string): boolean {
  if (lastShownStatus.get(deliveryId) === status) return true;
  remember(lastShownStatus, deliveryId, status);
  return false;
}

/** An event older than one already shown; events without a revision (older
 *  app processes) are never treated as stale. */
function isStale(deliveryId: string, revision: number | undefined): boolean {
  if (typeof revision !== "number") return false;
  const shown = lastShownRevision.get(deliveryId);
  if (shown !== undefined && revision < shown) return true;
  remember(lastShownRevision, deliveryId, revision);
  return false;
}

// TASK-1317: parent delivery → its retry child. A restart retry commits the
// parent FAILED together with the child, so "automatic retries have stopped"
// is false while the child lives; the parent stays in notification history.
const supersededBy = new Map<string, string>();

// TASK-1512: failed bot-to-bot relays still on screen, keyed by delivery, with
// the work they carried. A later delivery of the same task to the same target
// reaching DELIVERED settles them, whoever sent it (the redo may come from
// another bot), so the old ✕ stops reading as a live failure.
const openFailures = new Map<string, string>();

function sameWorkKey(event: InterBotDeliveryEvent): string | null {
  return event.task_id && event.target_bot_id ? JSON.stringify([event.target_bot_id, event.task_id]) : null;
}

/** Test seam: forget remembered delivery states. */
export function resetInterBotDeliveryTracking(): void {
  lastShownStatus.clear();
  lastShownRevision.clear();
  supersededBy.clear();
  openFailures.clear();
  useStartingOrdinaryTurns.getState().clear();
}

function dismissLiveNotice(deliveryId: string): void {
  const notifications = useNotificationStore.getState();
  const live = notifications.notifications.find((item) => item.dedupeKey === `inter-bot-delivery:${deliveryId}`);
  if (live) notifications.dismiss(live.id);
}

/** Events publish asynchronously, so the child may arrive before or after the
 *  parent's FAILED; either order ends with no live parent notice. */
function retireSupersededFailure(event: InterBotDeliveryEvent): void {
  if (event.retry_of_delivery_id) {
    remember(supersededBy, event.retry_of_delivery_id, event.delivery_id);
    dismissLiveNotice(event.retry_of_delivery_id);
  } else if (event.status === "FAILED" && supersededBy.has(event.delivery_id)) {
    dismissLiveNotice(event.delivery_id);
  }
}

/** TASK-1512: a later successful delivery of the same work settles an earlier
 *  sticky failure. Its receipt stays in the event log. Without a task_id the
 *  failure stays until dismissed, as before. */
function settleRedoneFailure(event: InterBotDeliveryEvent): void {
  if (isOrdinaryChat(event) || event.message_kind === "MODEL_SWITCH_CONTINUE") return;
  const work = sameWorkKey(event);
  if (!work) return;
  if (event.status === "FAILED") {
    remember(openFailures, event.delivery_id, work);
  } else if (event.status === "DELIVERED" && !event.steer_uncertain && event.stopped_after_start !== true) {
    for (const [deliveryId, failedWork] of [...openFailures]) {
      if (failedWork !== work || deliveryId === event.delivery_id) continue;
      openFailures.delete(deliveryId);
      dismissLiveNotice(deliveryId);
    }
  }
}

/** The explicit marker is authoritative. Older app processes set session_id
 *  (even null) only for ordinary chat; user_message_id alone is not enough. */
function isOrdinaryChat(event: InterBotDeliveryEvent): boolean {
  return event.ordinary_chat === true || (
    event.ordinary_chat === undefined && Object.prototype.hasOwnProperty.call(event, "session_id")
    && !!event.user_message_id
  );
}

/** Avoid painting a stale queued ACK after a faster lifecycle event. */
export function deliveryLifecycleStatus(deliveryId: string): string | null {
  const recorded = lastShownStatus.get(deliveryId);
  return recorded ? JSON.parse(recorded)[0] as string : null;
}

/** Echo the delivery on the bot bar (TASK-1108): the sender pulses on the first
 *  lifecycle event seen for a delivery; the target pulses once when the message
 *  reaches it — handed over (DISPATCHING) or steered in (DELIVERED with no
 *  DISPATCHING before it). Failed/cancelled never reached the target. The
 *  sender's typing bubble stays up until the delivery settles (TASK-2512). */
function pulseBotBar(event: InterBotDeliveryEvent, previousStatus: string | null): void {
  const { sender_bot_id: sender, target_bot_id: target } = event;
  if (!sender || !target) return;
  const pulses = useBotRelayPulses.getState();
  if (previousStatus === null) pulses.pulse(sender, "send", target);
  // A changed attempt/error re-emits the same status; that is not a new arrival.
  const arrived = previousStatus !== event.status && (event.status === "DISPATCHING"
    || (event.status === "DELIVERED" && previousStatus !== "DISPATCHING"));
  if (arrived) pulses.pulse(target, "receive", sender);
  const waited = event.reply_mode === "waited";
  // TASK-2521: an async sender is free the moment it sends, even while the
  // message queues behind a busy target, so its bubble only flashes once.
  if (event.status === "FAILED" || event.status === "CANCELLED") pulses.hush(event.delivery_id);
  else if (waited) {
    if (senderSettled(event.status, event.reply_mode)) pulses.hush(event.delivery_id);
    else pulses.talk(event.delivery_id, sender);
  } else if (previousStatus === null) pulses.talk(event.delivery_id, sender, BOT_RELAY_PULSE_MS);
}

/** When the sender stops "talking": only a waited send holds the bubble, until
 *  the reply is back (DELIVERED); failed or cancelled end it (TASK-2512/2521). */
export function senderSettled(status: string, replyMode: string | null | undefined): boolean {
  if (status === "DELIVERED" || status === "FAILED" || status === "CANCELLED") return true;
  return replyMode !== "waited";
}

/** Surface durable callback lifecycle without coupling it to turn rendering. */
export function handleInterBotDelivery(event: InterBotDeliveryEvent): void {
  if (!event.delivery_id || !event.status) return;
  const accepted = showDeliveryLifecycle(event);
  retireSupersededFailure(event);
  // A stale or repeated snapshot was not shown, so it cannot settle anything.
  if (accepted) settleRedoneFailure(event);
}

interface AcceptedLifecycle {
  uncertain: boolean;
  stopped: boolean;
  waitReason: ReturnType<typeof parseWaitReason>;
  previousStatus: string | null;
}

/** False when the event is older than, or identical to, what was already shown. */
function showDeliveryLifecycle(event: InterBotDeliveryEvent): boolean {
  if (isStale(event.delivery_id, event.revision)) return false;
  // TASK-1300: an uncertain steer re-publishes DELIVERED with the marker; that
  // is a new state, not a repeat.
  const uncertain = event.status === "DELIVERED" && !!event.steer_uncertain;
  const stopped = event.status === "DELIVERED" && event.stopped_after_start === true;
  // TASK-1676: a gate change republishes QUEUED with a new wait reason.
  const waitReason = parseWaitReason(event.wait_reason);
  const own = isOrdinaryChat(event);
  // TASK-4004: before the repeat check, since a new wait reason relabels a bot's
  // message in the chat but isn't news for its pill.
  if (!own) applyHeldLifecycle(event, waitReason);
  // TASK-4901: likewise, a message that grew is still the same QUEUED one.
  else if (event.joined && event.status === "QUEUED" && event.user_message_id) {
    const { message_ids: ids, text, attachments } = event.joined;
    absorbJoined(event.target_bot_id, event.user_message_id, ids, { content: text, attachments: normalizeHistoryAttachments(attachments) });
  }
  applySendNowLifecycle(event);
  const state = JSON.stringify([event.status, event.attempt_count, event.last_error, event.delivery_mode,
    uncertain ? event.steer_uncertain?.generation : null, stopped, own ? waitReason : null]);
  const previousStatus = deliveryLifecycleStatus(event.delivery_id);
  if (isRepeat(event.delivery_id, state)) return false;
  renderDeliveryLifecycle(event, { uncertain, stopped, waitReason, previousStatus });
  return true;
}

/** A failed delivery in words: whether the target never got it, or got it and broke. */
function failureText(event: InterBotDeliveryEvent, target: string, attempt = ""): string {
  if (isModelFailureReason(event.last_error)) return event.last_error!;
  const what = event.failed_after_start ? `${target} got the message, but its turn failed`
    : `Message delivery to ${target} failed`;
  return `${what}; automatic retries have stopped.${attempt}${event.last_error ? ` Reason: ${event.last_error}` : ""}`;
}

function renderDeliveryLifecycle(event: InterBotDeliveryEvent,
  { uncertain, stopped, waitReason, previousStatus }: AcceptedLifecycle): void {
  if (isOrdinaryChat(event)) {
    // The lifecycle owns the inline badge in every tab, not just the one
    // whose HTTP receipt admitted it (requeues are cancellable again too).
    if (event.user_message_id) {
      const queued = useOrdinaryQueuedDeliveries.getState();
      if (event.status === "QUEUED") {
        queued.queued(event.user_message_id, event.target_bot_id, event.delivery_id, waitReason ?? undefined);
      }
      // TASK-3484: a failed send stays visible on its bubble, never silently lost.
      // Once the bot has the message its reply says what failed; a Retry here
      // would run the work twice (TASK-4468).
      else if (event.status === "FAILED" && !event.failed_after_start) {
        queued.failed(event.user_message_id, event.target_bot_id, event.delivery_id, event.last_error, event.ts);
      }
      // TASK-3663: a cancelled send says "Cancelled" live, not a bare bubble.
      else if (event.status === "CANCELLED") {
        queued.cancelled(event.user_message_id, event.target_bot_id, event.delivery_id);
      }
      else queued.retire(event.user_message_id, event.delivery_id);
      // The typing-bubble marker outlives the Cancel badge through DISPATCHING
      // until the matching turn_start or a terminal status (TASK-2126).
      applyStartingLifecycle(event.status, event.user_message_id, event.target_bot_id, event.delivery_id,
        waitReason ?? undefined, { turnId: event.turn_id, nextRetryAt: event.next_retry_at });
    }
    const notifications = useNotificationStore.getState();
    const receipt = notifications.notifications.find((item) => item.dedupeKey === `inter-bot-delivery:${event.delivery_id}`);
    if (event.status === "FAILED") {
      notify.error(failureText(event, event.target_bot_id), {
        dedupeKey: `inter-bot-delivery:${event.delivery_id}`, replace: true,
        source: "Chat", title: `${event.target_bot_id} · Failed`, durationMs: null,
      });
    } else if (receipt && event.status !== "QUEUED") {
      // Retire an old in-page receipt toast (from a pre-HMR client) without
      // adding QUEUED → DISPATCHING → DELIVERED to notification history.
      notifications.dismiss(receipt.id);
    }
    if (event.status === "FAILED" || event.status === "CANCELLED") {
      emitAppEvent("app:ordinary-delivery-terminal", event);
    }
    return;
  }
  const sender = event.sender_bot_id ? senderName(event.sender_bot_id) : "Another bot";
  const target = event.target_bot_id || "target bot";
  const route = `${sender} → ${target}${event.task_id ? ` · ${event.task_id}` : ""}`;
  const attempt = event.attempt_count > 1 ? ` Attempt ${event.attempt_count}.` : "";
  const detail = event.last_error ? ` Reason: ${event.last_error}` : "";
  const modelSwitch = event.message_kind === "MODEL_SWITCH_CONTINUE";
  // The app's own messages (receipts, notices) show in the chat they go to; a
  // pill for each would bury the bots' relays (TASK-4542).
  if (event.sender_bot_id && senderKind(event.sender_bot_id) === "system" && !modelSwitch) return;
  // An async send has finished its exchange once the target accepts a turn.
  // Only a waited send holds this graphic open for the target's final reply.
  const asyncHandoff = event.status === "DISPATCHING" && event.reply_mode === "async" && !modelSwitch;
  const asyncTurnFinished = event.status === "DELIVERED" && !stopped && event.delivery_mode === "turn"
    && event.reply_mode === "async" && previousStatus === "DISPATCHING" && !modelSwitch;
  const phase = uncertain ? "uncertain" : stopped ? "stopped" : asyncHandoff ? "handoff" : RELAY_PHASE[event.status];
  if (!modelSwitch) pulseBotBar(event, previousStatus);
  const options = {
    dedupeKey: `inter-bot-delivery:${event.delivery_id}`,
    replace: true,
    source: modelSwitch ? "Model switch" : "Bot message",
    relay: { from: event.sender_bot_id, to: event.target_bot_id, phase,
      ...(modelSwitch ? { kind: "model-switch" as const } : {}),
      deliveryId: event.delivery_id, retryOfDeliveryId: event.retry_of_delivery_id ?? undefined,
      reason: event.last_error ?? undefined, attemptCount: event.attempt_count,
      nextRetryAt: event.next_retry_at ?? undefined, deliveryMode: event.delivery_mode ?? undefined,
      replyMode: event.reply_mode ?? undefined,
      ...(event.failed_after_start ? { failedAfterStart: true } : {}),
      retryable: event.session_policy === "continue" && event.message_kind !== "CONTEXT_MAINTENANCE" },
    ...(phase === "queued" ? { durationMs: RELAY_QUEUED_MS }
      : phase === "sending" || phase === "working" ? { durationMs: RELAY_IN_FLIGHT_MS } : {}),
  } as const;

  if (uncertain) {
    const why = event.steer_uncertain?.reason ? ` (${event.steer_uncertain.reason})` : "";
    notify.warning(`${modelSwitch ? "The model-switch continuation" : "The message"} may not have reached ${target}: `
      + `the bridge couldn't confirm whether it ran${why}. It will not be re-sent.`, {
      ...options, title: `${modelSwitch ? `${target} · Model switch` : route} · Delivery uncertain`, durationMs: null,
    });
    return;
  }

  if (stopped) {
    notify.warning(`${modelSwitch ? "The model-switch continuation" : "The message"} to ${target} was stopped by user after it ran. `
      + "Partial work may have happened; it will not be automatically re-sent.", {
      ...options, title: `${modelSwitch ? `${target} · Model switch` : route} · Stopped after start`,
      durationMs: null,
    });
    return;
  }

  if (modelSwitch) {
    const messages = {
      QUEUED: "Continuation queued after the model switch.",
      STEERING: "Sending the model-switch continuation into the active turn.",
      DISPATCHING: "Continuing work after the model switch; the turn is still running.",
      DELIVERED: event.delivery_mode === "steer"
        ? "Model-switch continuation accepted by the active turn; this is not a completion receipt."
        : "The model-switch continuation turn completed.",
      FAILED: "Model-switch continuation failed; automatic retries have stopped.",
      CANCELLED: "Model-switch continuation cancelled.",
    };
    const tone = event.status === "FAILED" ? "error" : event.status === "DELIVERED" ? "success"
      : event.status === "CANCELLED" ? "warning" : "info";
    useNotificationStore.getState().notify(`${messages[event.status]}${attempt}${detail}`, {
      ...options, tone, title: `${target} · Model switch`,
      ...(event.status === "FAILED" ? { durationMs: null } : {}),
    });
    return;
  }

  if (event.status === "QUEUED") {
    const retryAt = event.next_retry_at ? new Date(event.next_retry_at) : null;
    const retry = retryAt && Number.isFinite(retryAt.getTime())
      ? ` Next retry at ${retryAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}.`
      : "";
    notify.info(`Message queued for ${target}; delivery is not confirmed yet.${attempt}${retry}${detail}`, {
      ...options, title: `${route} · Queued`,
    });
  } else if (event.status === "STEERING") {
    notify.info(`Sending the message into ${target}'s current turn at the next tool boundary.${attempt}`, {
      ...options, title: `${route} · Sending to active turn`,
    });
  } else if (event.status === "DISPATCHING") {
    if (asyncHandoff) {
      notify.info(`Message handed to ${target}; ${target} is processing separately. The sender is not waiting for a reply.`, {
        ...options, title: `${route} · Handed off`, durationMs: 4_000,
      });
    } else {
      notify.info(`Waiting for ${target} to finish the turn and return the reply.${attempt}`, {
        ...options, title: `${route} · Waiting for reply`,
      });
    }
  } else if (event.status === "DELIVERED") {
    const result = event.delivery_mode === "steer"
      ? " Added to the active turn; this is not a completion receipt."
      : event.delivery_mode === "turn" ? " The message's turn completed successfully." : "";
    const id = notify.success(`Message delivered to ${target}.${result}`, {
      ...options, title: `${route} · Delivered`,
    });
    // The async handoff already completed the sender's animation. Keep the
    // later target-turn outcome in the event log without replaying the pill.
    if (asyncTurnFinished) useNotificationStore.getState().dismiss(id);
  } else if (event.status === "FAILED") {
    notify.error(failureText(event, target, attempt), {
      ...options, title: `${route} · Failed`, durationMs: null,
    });
  } else if (event.status === "CANCELLED") {
    notify.warning(`Message delivery to ${target} was cancelled.${detail}`, {
      ...options, title: `${route} · Cancelled`,
    });
  }
}
