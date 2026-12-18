import { useEffect, useState } from "react";
import { useBotBySlug } from "@/lib/useBots";
import { cancelQueuedDelivery } from "./cancelQueuedDelivery";
import { useOrdinaryQueuedDeliveries, type QueuedDelivery } from "./turns/ordinaryQueuedDeliveries";
import { canSendNow, queuedLabel, sendNowCopy } from "./turns/queuedWaitReason";
import { sendQueuedDeliveryNow } from "./sendQueuedDeliveryNow";
import { useCachedLiveOpsJobs } from "../system/useLiveOpsJobs";
import { holdingJobForBot, operationLabel } from "../system/liveOpsJobs";

type Props = { messageId: string; entry: QueuedDelivery };

/** Idle sends use ordinary admission, not QueuedSteerStatus. Suppress its whole
 * transient row for the same second, without delaying authoritative state.
 * Unmount/identity changes cancel the timer; no stale Cancel control survives. */
export function SettledOrdinaryQueuedDeliveryStatus({ messageId, entry }: Props) {
  const { bot } = useBotBySlug(entry.botId);
  return <DelayedOrdinaryQueuedDeliveryStatus key={JSON.stringify([messageId, entry.botId, entry.deliveryId])}
    messageId={messageId} entry={entry} botName={bot?.name} botBackend={bot?.agent_backend} />;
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
  { messageId, entry, botName, botBackend }: { messageId: string; entry: QueuedDelivery; botName?: string; botBackend?: string | null },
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

  return (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-2 text-caption text-white/80" role="status">
      <span>{entry.state === "cancelling" ? "Cancelling…" : isSending ? "Sending now…" : queuedLabel(entry.waitReason, botName || entry.botId, holdingJob ? operationLabel(holdingJob.operation) : undefined, steerRefusal)}</span>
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
