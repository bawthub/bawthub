"use client";

/**
 * Footer for an assistant turn — one receipt line: actions (copy, read aloud,
 * fold, abort, delete) on the left, the TurnStats facts on the right. Running turns
 * render it too, from a provisional message with no id: the elapsed time
 * replaces the timestamp and fork/delete wait for the saved message. The stats
 * panel only mounts once streaming has finished.
 */
import React, { useState } from "react";
import { Check, Copy, Loader2, Square, Trash2, Volume2 } from "lucide-react";
import { MessageStopButton } from "./turns/MessageStopButton";
import { formatDuration, formatMessageTimestamp } from "./chatTimestamps";
import { copyText } from "./clipboard";
import { ForkMessageButton } from "./threads/forkThread";
import { TurnStats } from "./TurnStats";
import { RECEIPT_BUTTONS } from "./turnStatsLayout";
import { ReplyFoldButton } from "./ReplyFold";
import { useStreamElapsed } from "./turns/useStreamElapsed";
import { useManualSpeakContext } from "./useManualSpeak";
import { pauseResponseAudio, playResponseAudio, useResponseAudio } from "./responseAudio/responseAudioStore";
import type { Message } from "./useChatStore";
import type { MessageStreamState } from "./useMessageStreamState";
import { SessionResetDetails } from "./threads/SessionResetDetails";
import { isSessionResetReceipt } from "./threads/sessionDetailsApi";

const liveSpeakKey = (promptId?: string) => (promptId ? `live-reply:${promptId}` : undefined);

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

  // On-demand "read this message aloud" (TASK-535). Reuses the shared streaming
  // voice pipeline + settings via the per-pane ManualSpeak context.
  const manualSpeak = useManualSpeakContext();
  // TASK-2671: a running reply has no saved id, so its read is keyed by its
  // prompt. Once saved, the reply keeps that key while that read is still
  // active, so playback and the icon carry across the commit.
  const liveKey = liveSpeakKey(message.replyToMessageId);
  const liveRead = !!liveKey && [manualSpeak.speakingId, manualSpeak.loadingId, manualSpeak.errorId].includes(liveKey);
  const speakKey = liveRead || !message.id ? liveKey : message.id;
  const isSpeaking = !!speakKey && manualSpeak.speakingId === speakKey;
  const isSpeakLoading = !!speakKey && manualSpeak.loadingId === speakKey;
  const isSpeakError = !!speakKey && manualSpeak.errorId === speakKey;
  // TASK-2746: the latest reply's finished recording plays from storage;
  // partial, missing or older replies are synthesized again.
  const storedAudio = useResponseAudio((s) => (message.id ? s.byId[message.id] : undefined)) ?? message.responseAudio;
  const storedId = !liveRead && message.id && storedAudio?.status === "finalized" && storedAudio.available ? message.id : null;
  const storedPlaying = useResponseAudio((s) => !!storedId && s.activeId === storedId && s.playing);

  const { elapsed, final: finalElapsed } = useStreamElapsed(streamState.isStreaming, streamState.startedAt);
  // TASK-3227: no ticker while streaming; the composer's turn chip is the one
  // live timer. Afterwards the durable prompt→reply span (survives reloads),
  // falling back to this session's measured stream time.
  const durationLabel = streamState.isStreaming ? "" : formatDuration(elapsed ?? turnDurationMs ?? finalElapsed);

  return (
    // TASK-3062: one receipt line, no box: buttons left (16 px icons in 28 px
    // targets), the facts right in one muted style. Below 26 rem of pane width
    // the facts wrap under the buttons (container query, so split panes and
    // folded phones follow their own width).
    <div data-turn-receipt className="@container w-full min-w-0">
      <div className={`flex flex-wrap items-center gap-x-0.5 min-w-0 ${RECEIPT_BUTTONS}`}>
        {message.stopped && !streamState.isStreaming && (
          // TASK-1267: one Stopped marker, from turn metadata, live and on reload.
          <span className="order-last px-1 text-caption text-amber-200/60 whitespace-nowrap @[31rem]:order-none" title="You stopped this turn">
            Stopped
          </span>
        )}
        {message.content && (
          // Live turns copy the text received so far.
          <button
            type="button"
            onClick={async () => {
              if (await copyText(message.content)) {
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
        {storedId ? (
          <button
            type="button"
            onClick={() => {
              if (storedPlaying) pauseResponseAudio();
              else {
                manualSpeak.stop();
                void playResponseAudio(storedId);
              }
            }}
            className={`p-0.5 rounded transition-colors ${
              storedPlaying ? "text-cyan-300 hover:text-cyan-200" : "text-white/60 hover:bg-white/[0.08] hover:text-white"
            }`}
            title={storedPlaying ? "Stop reading" : "Read aloud"}
            aria-label={storedPlaying ? "Stop reading message" : "Read message aloud"}
            data-source="saved"
          >
            {storedPlaying ? <Square className="h-4 w-4 fill-current" /> : <Volume2 className="h-4 w-4" />}
          </button>
        ) : manualSpeak.available &&
          message.content &&
          speakKey && (
            <button
              type="button"
              // A live read uses the text present at the tap.
              onClick={() => manualSpeak.speak(speakKey, message.content)}
              className={`p-0.5 rounded transition-colors ${
                isSpeakError
                  ? "text-red-400/80 hover:text-red-300"
                  : isSpeaking || isSpeakLoading
                    ? "text-cyan-300 hover:text-cyan-200"
                    : "text-white/60 hover:bg-white/[0.08] hover:text-white"
              }`}
              title={
                isSpeaking
                  ? "Stop reading"
                  : isSpeakLoading
                    ? "Loading voice…"
                    : isSpeakError
                      ? "Voice error — tap to retry"
                      : "Read aloud"
              }
              aria-label={isSpeaking ? "Stop reading message" : "Read message aloud"}
            >
              {isSpeakLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isSpeaking ? (
                <Square className="h-4 w-4 fill-current" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>
          )}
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
            one run, right-aligned; below 31 rem they take their own line
            (TASK-3614: the 13 px compact facts need ~340 px beside the actions).
            TASK-3127: the facts never wrap; they shorten and drop instead. */}
        {/* TASK-3013: live and saved share this layout so a narrow pane doesn't
            rewrap the receipt at turn end; live reserves the facts' wrapped
            lines (time and model, then quota) that only arrive with the save.
            TASK-3082: reserve one line, not two; at phone width the facts fit
            on one, and an empty second line read as a gap above the composer. */}
        <div className={`basis-full @[31rem]:basis-0 @[31rem]:flex-1 ${streamState.isStreaming ? "min-h-7 @[31rem]:min-h-0" : ""} min-w-0 [&_[data-provider-quota]]:ml-0 [&_[data-turn-stats]]:justify-start @[31rem]:[&_[data-turn-stats]]:justify-end`}>
          {/* TASK-3013: present while live too (the live elapsed time is its
              duration), so the receipt doesn't grow at turn end. */}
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
        </div>
      </div>
    </div>
  );
});
