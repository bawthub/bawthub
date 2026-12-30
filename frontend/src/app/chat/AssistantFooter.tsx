"use client";

/**
 * Footer for an assistant turn — one receipt line: actions (copy, read aloud,
 * fold, abort, delete) on the left, the TurnStats facts on the right. Running turns
 * render it too, from a provisional message with no id: the prompt's time holds
 * the finish time's place and fork/delete wait for the saved message.
 */
import React, { useState } from "react";
import { Check, Copy, Trash2 } from "lucide-react";
import { MessageStopButton } from "./turns/MessageStopButton";
import { formatDuration, formatMessageTimestamp } from "./chatTimestamps";
import { copyToClipboard } from "@/lib/clipboard";
import { ForkMessageButton } from "./threads/forkThread";
import { TurnStats } from "./TurnStats";
import { RECEIPT_BUTTONS } from "./turnStatsLayout";
import { ReplyFoldButton } from "./ReplyFold";
import { useStreamElapsed } from "./turns/useStreamElapsed";
import { ReadAloudButton, useReadingLeft } from "./responseAudio/ReadAloudButton";
import { formatClock } from "@/lib/format";
import type { Message } from "./useChatStore";
import type { MessageStreamState } from "./useMessageStreamState";
import { SessionResetDetails } from "./threads/SessionResetDetails";
import { isSessionResetReceipt } from "./threads/sessionDetailsApi";

export const AssistantFooter = React.memo(function AssistantFooter({
  message,
  streamState,
  selectedBot,
  onDelete,
  onAbort,
  turnDurationMs,
  liveQuota = true,
}: {
  message: Message;
  streamState: MessageStreamState;
  selectedBot: string;
  onDelete?: (id: string) => void;
  onAbort?: () => void;
  /** Prompt-to-reply duration from the transcript timestamps. */
  turnDurationMs?: number;
  /** False on older turns: show the stored quota snapshot, never live quota. */
  liveQuota?: boolean;
}) {
  const [copiedMsg, setCopiedMsg] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const timestamp = formatMessageTimestamp(message.completedAt ?? message.timestamp);

  const readingLeft = useReadingLeft(message);

  const { elapsed, final: finalElapsed } = useStreamElapsed(streamState.isStreaming, streamState.startedAt);
  // TASK-3227: no ticker while streaming; the composer's turn chip is the one
  // live timer. Afterwards the durable prompt→reply span (survives reloads),
  // falling back to this session's measured stream time.
  const durationLabel = streamState.isStreaming ? "" : formatDuration(elapsed ?? turnDurationMs ?? finalElapsed);

  return (
    // TASK-3062: one receipt line, no box: buttons left (16 px icons in 28 px
    // targets), the facts right in one muted style, on one line at every width.
    <div data-turn-receipt className="w-full min-w-0">
      <div className={`flex items-center min-w-0 sm:gap-x-0.5 ${RECEIPT_BUTTONS}`}>
        {message.stopped && !streamState.isStreaming && (
          // TASK-1267: one Stopped marker, from turn metadata, live and on reload.
          <span className="shrink-0 px-1 text-caption text-amber-200/60 whitespace-nowrap" title="You stopped this turn">
            Stopped
          </span>
        )}
        {message.content && (
          // Live turns copy the text received so far.
          <button
            type="button"
            onClick={async () => {
              if (await copyToClipboard(message.content)) {
                setCopiedMsg(true);
                setTimeout(() => setCopiedMsg(false), 2000);
              }
            }}
            className="p-0.5 rounded text-white/60 hover:bg-white/[0.08] hover:text-white transition-colors"
            title="Copy message"
          >
            {copiedMsg ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
          </button>
        )}
        <ForkMessageButton messageId={message.id} />
        <ReadAloudButton message={message} bot={selectedBot} />
        <ReplyFoldButton />
        {onAbort && (
          <MessageStopButton botId={selectedBot} onAbort={onAbort}
            className="rounded-md text-red-400/80 hover:text-red-300 transition-colors" />
        )}
        {onDelete && message.id && !streamState.isStreaming && (
          <button
            type="button"
            onClick={() => {
              if (confirmDelete) {
                onDelete(message.id!);
                setConfirmDelete(false);
              } else {
                setConfirmDelete(true);
                setTimeout(() => setConfirmDelete(false), 3000);
              }
            }}
            className={`p-0.5 rounded transition-colors ${
              confirmDelete
                ? "text-red-400 animate-pulse"
                : "text-white/60 hover:bg-white/[0.08] hover:text-red-400/80"
            }`}
            title={confirmDelete ? "Tap again to confirm delete" : "Delete message"}
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
        {!streamState.isStreaming && message.id && isSessionResetReceipt(message.content) && (
          <SessionResetDetails botId={selectedBot} messageId={message.id} />
        )}
        {/* Fills the rest of the row: the stats are a size container, so an
            auto-width box would collapse to zero and overflow. Facts read as
            one run, right-aligned. TASK-3127: they never wrap; they shorten
            and drop instead. TASK-3614: one line at every width, phones too;
            what doesn't fit is in the panels a tap opens. */}
        {/* TASK-3013: live reserves the line height, so the receipt doesn't
            grow at turn end. */}
        <div className={`min-w-0 flex-1 basis-0 ${streamState.isStreaming ? "min-h-7" : ""} [&_[data-provider-quota]]:ml-0`}>
          {/* TASK-3013: present while live too, so the receipt doesn't grow at
              turn end. TASK-3082: it shows what is known so far. */}
          {/* TASK-4196: while the reply is read aloud, its time left stands in for the facts. */}
          {readingLeft !== null ? (
            <div className="flex min-h-7 items-center justify-end whitespace-nowrap px-1 text-label font-medium leading-4 tabular-nums text-white/65">
              {formatClock(readingLeft)} left
            </div>
          ) : (
            <TurnStats
              model={message.model ?? null}
              durationLabel={durationLabel}
              timestamp={timestamp}
              usage={message.tokenUsage ?? null}
              liveQuota={liveQuota}
              quotaSnapshot={message.quotaSnapshot ?? null}
              selectedBot={selectedBot}
              userMessageId={message.replyToMessageId}
              live={streamState.isStreaming}
            />
          )}
        </div>
      </div>
    </div>
  );
});
