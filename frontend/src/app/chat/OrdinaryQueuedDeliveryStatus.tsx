import { useCallback, useEffect, useState } from "react";
import { toEpochMs } from "@/lib/dates";
import { useBotBySlug } from "@/lib/useBots";
import { cancelQueuedDelivery } from "./cancelQueuedDelivery";
import { useOrdinaryQueuedDeliveries, type QueuedDelivery } from "./turns/ordinaryQueuedDeliveries";
import { queuedLabel, queuedRunLabel, sendNowCopy, STEERING_LABEL } from "./turns/queuedWaitReason";
import { sendQueuedDeliveryNow } from "./sendQueuedDeliveryNow";
import { useSendNowClick, type SendNowClick } from "./turns/sendNowClicks";
import { useSideChats } from "./sideChat/sideChatStore";
import { joinsSettled } from "./stream/sendJoin";
import { retrySender } from "./stream/sendAnyway";
import { useChatStore } from "./useChatStore";
import type { Message } from "./messageTypes";
import { useAppStore } from "@/lib/useAppStore";
import { QueuedButton, QueuedButtons, QueuedButtonSpace } from "./QueuedButtons";
import { canEditQueued, startQueuedEdit, useQueuedEdit } from "./queuedEdit";
import { useCachedLiveOpsJobs } from "../system/useLiveOpsJobs";
import { holdingJobForBot, operationLabel } from "../system/liveOpsJobs";

type Props = { messageId: string; entry: QueuedDelivery; /** Its content; with it the row offers Edit. */ message?: Message; /** The bubble's side. */ align?: "start" | "end"; /** How many messages this label speaks for, once they wait for sure. */ run?: number };

/** Idle sends use ordinary admission, not QueuedSteerStatus. Suppress its whole
 * transient row for the same second, without delaying authoritative state.
 * Unmount/identity changes cancel the timer; no stale Cancel control survives. */
export function SettledOrdinaryQueuedDeliveryStatus({ messageId, entry, message, align, run }: Props) {
  const { bot } = useBotBySlug(entry.botId);
  if (entry.state === "failed") return <FailedDeliveryStatus messageId={messageId} entry={entry} message={message} />;
  if (entry.state === "cancelled") return <CancelledDeliveryStatus messageId={messageId} entry={entry} />;
  // Behind a running turn there is no quick admission to wait out, and a label
  // that came a second late would move the queue under the reader.
  if (run) return <OrdinaryQueuedDeliveryStatus messageId={messageId} entry={entry} message={message} botName={bot?.name} botBackend={bot?.agent_backend} align={align} run={run} />;
  return <DelayedOrdinaryQueuedDeliveryStatus key={JSON.stringify([messageId, entry.botId, entry.deliveryId])}
    messageId={messageId} entry={entry} message={message} botName={bot?.name} botBackend={bot?.agent_backend} align={align} />;
}

const ROW_BUTTON = "min-h-11 rounded-lg px-3 ring-1 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80";

/** What a Retry sends again. Files given inline to a private bot were never stored. */
const storedFiles = (message?: Message) => (message?.attachments ?? []).filter((file) => !file.inline);
const sameSend = (a: Message, b: Message) => a.content.trim() === b.content.trim()
  && storedFiles(a).map((file) => file.assetId).join() === storedFiles(b).map((file) => file.assetId).join();

/** TASK-4439: the same message went out again after this one failed, from any device. */
function sentAgain(messages: Message[], failed: Message | undefined, entry: QueuedDelivery): boolean {
  const failedAt = toEpochMs(entry.failedAt);
  if (!failed || failedAt === null) return false;
  return messages.some((other) => other.role === "user" && other.id !== failed.id
    && (toEpochMs(other.timestamp) ?? 0) > failedAt && sameSend(other, failed));
}

/** TASK-3484: a FAILED delivery stays on its bubble, never silently lost.
 * Retry is an ordinary send of the same text and files; this local bubble goes
 * with it, here and on every other device showing it. */
export function FailedDeliveryStatus({ messageId, entry, message }: { messageId: string; entry: QueuedDelivery; message?: Message }) {
  // Retry is an ordinary send to Main, so a side chat's message never offers it (TASK-3888).
  const isSide = useSideChats((state) => !!state.sideMessages[messageId]);
  const sender = isSide ? null : retrySender(entry.botId);
  const text = message?.content ?? "";
  const files = storedFiles(message);
  const canRetry = !!sender && (!!text.trim() || files.length > 0);
  const resent = useChatStore((state) => !isSide && sentAgain(state.bots[entry.botId]?.messages ?? [], message, entry));
  const { botId, deliveryId } = entry;
  const dismiss = useCallback(() => {
    useOrdinaryQueuedDeliveries.getState().retire(messageId, deliveryId);
    useChatStore.getState().removeMessage(botId, messageId);
  }, [messageId, botId, deliveryId]);
  useEffect(() => { if (resent) dismiss(); }, [resent, dismiss]);
  function retry() {
    if (!sender || !canRetry) return;
    dismiss();
    void sender(text, files);
  }
  return (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-2 text-caption text-rose-200" role="alert" data-send-failed="">
      <span>Not delivered{entry.lastError ? ` · ${entry.lastError}` : ""}</span>
      {canRetry && (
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
  { messageId, entry, message, botName, botBackend, align, run = 1 }: Props & { botName?: string; botBackend?: string | null },
) {

  const jobs = useCachedLiveOpsJobs();
  const user = useAppStore((s) => s.selectedUser);
  const edit = useQueuedEdit(entry.botId, user);
  const steerRefusal = useOrdinaryQueuedDeliveries((s) => s.steerRefusals[messageId]);
  const holdingJob = entry.waitReason?.kind === "system_hold" && entry.waitReason.gate === "quiesce"
    ? holdingJobForBot(jobs, entry.botId, botBackend) : null;

  /** This message and the ones drawn in it: a bot's are still separate deliveries (TASK-4901). */
  async function each(act: (id: string, delivery: QueuedDelivery) => Promise<unknown>) {
    await joinsSettled(messageId); // what the user just added goes with it
    const { messages } = useOrdinaryQueuedDeliveries.getState();
    const ids = [messageId, ...(message?.joinedIds ?? [])].filter((id) => messages[id]?.state === "queued");
    await Promise.all(ids.map((id) => act(id, messages[id])));
  }

  const cancel = () => each(async (id, { deliveryId }) => {
    useOrdinaryQueuedDeliveries.getState().cancelling(id, deliveryId);
    if (!await cancelQueuedDelivery(deliveryId)) useOrdinaryQueuedDeliveries.getState().retryCancel(id, deliveryId);
    // A successful request is not a cancellation receipt. Wait for SSE.
  });

  const click = useSendNowClick(messageId);
  const label = queuedLabel(entry.waitReason, botName || entry.botId, holdingJob ? operationLabel(holdingJob) : undefined, steerRefusal);

  // Inside the running reply already (TASK-4004): it only says where it is.
  if (entry.steering) return click?.state === "sending" ? <SendNowOutcome click={click} />
    : <div className={`mt-1 px-1 text-caption text-white/80 ${align === "start" ? "text-left" : "text-right"}`} role="status">{queuedRunLabel(STEERING_LABEL, run)}</div>;

  // TASK-4824: every waiting message has the same row, whoever wrote it. Behind a
  // running turn "Queued" says it all; a hold says what it waits for.
  const isSending = click?.state === "sending";
  const isQueued = entry.state === "queued";
  const isHold = entry.waitReason?.kind === "system_hold";
  const sendNow = sendNowCopy(entry.waitReason, entry.fromOther);
  const says = entry.state === "cancelling" ? (edit?.messageId === messageId ? "Opening to edit…" : "Cancelling…") : isHold ? label : "Queued";
  return (
    <div className="mt-1 text-right text-caption text-white/80" role="status" data-queued-row="">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!isSending && <span className={isHold ? undefined : "text-[#e5debe]"} title={isQueued && !isHold ? label : undefined}>{says}</span>}
        <QueuedButtons>
          {isQueued && !isSending && !entry.fromOther && message && !edit && canEditQueued(message) && (
            <QueuedButton label="Edit" onClick={() => void startQueuedEdit(message, entry.botId, user, { kind: "delivery", deliveryId: entry.deliveryId })} />
          )}
          {isQueued && !isSending && entry.fromOther && (
            <QueuedButton label="Hide" hint="Hide until you refresh. It's still delivered."
              onClick={() => useOrdinaryQueuedDeliveries.getState().hide([messageId, ...(message?.joinedIds ?? [])])} />
          )}
          {!isSending && <QueuedButton label="Cancel delivery" short="Cancel" onClick={() => void cancel()} disabled={!isQueued} />}
          {isQueued && (isSending || sendNow) && <QueuedButton tone="strong" label={isSending ? "Sending…" : sendNow!.label} short={isSending ? undefined : "Send now"} hint={isSending ? undefined : sendNow!.cost}
            onClick={() => void each((id, delivery) => sendQueuedDeliveryNow(id, delivery.botId, delivery.deliveryId))} disabled={isSending} />}
          {isQueued && !isSending && !sendNow && <QueuedButtonSpace label="Send now" />}
        </QueuedButtons>
      </div>
      {click?.state === "refused" && isQueued && <p className="mt-1">{click.text}</p>}
    </div>
  );
}

/** A message sent on with Send now, inside the reply it was sent to. */
export function SendNowOutcome({ click }: { click: SendNowClick }) {
  if (click.state === "refused") return null;
  const sent = click.state === "sent";
  return <div className={`mt-1 px-1 text-right text-caption ${sent ? "text-emerald-200" : "text-white/80"}`} role="status">{sent ? "Sent to the running reply" : "Sending…"}</div>;
}
