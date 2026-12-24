import { useEffect, useState } from "react";
import { useBotBySlug } from "@/lib/useBots";
import { cancelQueuedDelivery } from "./cancelQueuedDelivery";
import { useOrdinaryQueuedDeliveries, type QueuedDelivery } from "./turns/ordinaryQueuedDeliveries";
import { canSendNow, queuedLabel, sendNowCopy, STEERING_LABEL } from "./turns/queuedWaitReason";
import { sendQueuedDeliveryNow } from "./sendQueuedDeliveryNow";
import { useSideChats } from "./sideChat/sideChatStore";
import { retrySender } from "./stream/sendAnyway";
import { useChatStore } from "./useChatStore";
import { useCachedLiveOpsJobs } from "../system/useLiveOpsJobs";
import { holdingJobForBot, operationLabel } from "../system/liveOpsJobs";

type Props = { messageId: string; entry: QueuedDelivery; /** The bubble's side. */ align?: "start" | "end" };

/** Idle sends use ordinary admission, not QueuedSteerStatus. Suppress its whole
 * transient row for the same second, without delaying authoritative state.
 * Unmount/identity changes cancel the timer; no stale Cancel control survives. */
export function SettledOrdinaryQueuedDeliveryStatus({ messageId, entry, text, align }: Props & { text?: string }) {
  const { bot } = useBotBySlug(entry.botId);
  if (entry.state === "failed") return <FailedDeliveryStatus messageId={messageId} entry={entry} text={text ?? ""} />;
  if (entry.state === "cancelled") return <CancelledDeliveryStatus messageId={messageId} entry={entry} />;
  return <DelayedOrdinaryQueuedDeliveryStatus key={JSON.stringify([messageId, entry.botId, entry.deliveryId])}
    messageId={messageId} entry={entry} botName={bot?.name} botBackend={bot?.agent_backend} align={align} />;
}

const ROW_BUTTON = "min-h-11 rounded-lg px-3 ring-1 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80";

/** TASK-3484: a FAILED delivery stays on its bubble, never silently lost.
 * Retry is an ordinary send of the same text; this local bubble goes with it. */
export function FailedDeliveryStatus({ messageId, entry, text }: { messageId: string; entry: QueuedDelivery; text: string }) {
  // Retry is an ordinary send to Main, so a side chat's message never offers it (TASK-3888).
  const isSide = useSideChats((state) => !!state.sideMessages[messageId]);
  const sender = isSide ? null : retrySender(entry.botId);
  function dismiss() {
    useOrdinaryQueuedDeliveries.getState().retire(messageId, entry.deliveryId);
    useChatStore.getState().removeMessage(entry.botId, messageId);
  }
  function retry() {
    if (!sender || !text.trim()) return;
    dismiss();
    void sender(text);
  }
  return (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-2 text-caption text-rose-200" role="alert">
      <span>Not delivered{entry.lastError ? ` · ${entry.lastError}` : ""}</span>
      {sender && text.trim() && (
        <button type="button" onClick={retry} className={`${ROW_BUTTON} text-white ring-white/50`}>Retry</button>
      )}
      <button type="button" onClick={dismiss} className={`${ROW_BUTTON} text-white/80 ring-white/30`}>Dismiss</button>
    </div>
  );
}

/** TASK-3663: a cancelled send never reached the bot; say so until dismissed. */
function CancelledDeliveryStatus({ messageId, entry }: { messageId: string; entry: QueuedDelivery }) {
  function dismiss() {
    useOrdinaryQueuedDeliveries.getState().retire(messageId, entry.deliveryId);
    useChatStore.getState().removeMessage(entry.botId, messageId);
  }
  return (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-2 text-caption text-white/70" role="status">
      <span>Cancelled · not sent</span>
      <button type="button" onClick={dismiss} className={`${ROW_BUTTON} text-white/80 ring-white/30`}>Dismiss</button>
    </div>
  );
}

function DelayedOrdinaryQueuedDeliveryStatus(props: Parameters<typeof OrdinaryQueuedDeliveryStatus>[0]) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 1000);
    return () => clearTimeout(timer);
  }, []);
  return visible ? <OrdinaryQueuedDeliveryStatus {...props} /> : null;
}

/** Inline receipt beside the pending user message, not a global notification.
 * The message waits for the bot's turn to end (TASK-1243: also a turn that
 * can't take a steer) or for a system hold (TASK-1676: a restart or freeze,
 * not the bot), so the label says when it goes, not just that it waits. */
export function OrdinaryQueuedDeliveryStatus(
  { messageId, entry, botName, botBackend, align }: Props & { botName?: string; botBackend?: string | null },
) {

  const jobs = useCachedLiveOpsJobs();
  const steerRefusal = useOrdinaryQueuedDeliveries((s) => s.steerRefusals[messageId]);
  const holdingJob = entry.waitReason?.kind === "system_hold" && entry.waitReason.gate === "quiesce"
    ? holdingJobForBot(jobs, entry.botId, botBackend) : null;

  async function cancel() {
    const current = useOrdinaryQueuedDeliveries.getState().messages[messageId];
    if (!current || current.state !== "queued") return;
    useOrdinaryQueuedDeliveries.getState().cancelling(messageId, current.deliveryId);
    if (!await cancelQueuedDelivery(current.deliveryId)) {
      useOrdinaryQueuedDeliveries.getState().retryCancel(messageId, current.deliveryId);
    }
    // A successful request is not a cancellation receipt. Wait for SSE.
  }

  // TASK-1749: force past a system hold; the lifecycle (SSE) retires the row.
  const [sending, setSending] = useState<string | null>(null);
  const sendNow = canSendNow(entry.waitReason, entry.state) ? sendNowCopy(entry.waitReason) : null;
  async function forceSend() {
    const current = useOrdinaryQueuedDeliveries.getState().messages[messageId];
    if (!current || current.state !== "queued") return;
    setSending(current.deliveryId);
    if (!await sendQueuedDeliveryNow(current.deliveryId)) setSending(null);
  }
  const isSending = sending === entry.deliveryId;

  const label = entry.steering ? STEERING_LABEL
    : queuedLabel(entry.waitReason, botName || entry.botId, holdingJob ? operationLabel(holdingJob) : undefined, steerRefusal);

  // TASK-4004: a bot's or the system's message says where it is; it isn't the user's to cancel here.
  if (entry.fromOther) return <div className={`mt-1 px-1 text-caption text-white/80 ${align === "start" ? "text-left" : "text-right"}`} role="status">{label}</div>;

  return (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-2 text-caption text-white/80" role="status">
      <span>{entry.state === "cancelling" ? "Cancelling…" : isSending ? "Sending now…" : label}</span>
      {sendNow && (
        <button type="button" onClick={() => void forceSend()} disabled={isSending}
          title={sendNow.cost} aria-label={sendNow.cost}
          className="min-h-11 rounded-lg px-3 text-white ring-1 ring-white/50 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 disabled:cursor-not-allowed disabled:opacity-50">
          {sendNow.label}
        </button>
      )}
      <button type="button" onClick={() => void cancel()} disabled={entry.state === "cancelling"}
        className="min-h-11 rounded-lg px-3 text-white/80 ring-1 ring-white/30 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 disabled:cursor-not-allowed disabled:opacity-50">
        Cancel delivery
      </button>
    </div>
  );
}
