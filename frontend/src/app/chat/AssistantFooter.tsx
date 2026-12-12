"use client";

/**
 * Footer for an assistant turn — an action row (timestamp, copy, read aloud,
 * fold, abort, delete) above the responsive TurnStats panel. Running turns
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
import { ReplyFoldButton } from "./ReplyFold";
import { useStreamElapsed } from "./turns/useStreamElapsed";
import { useManualSpeakContext } from "./useManualSpeak";
import { pauseResponseAudio, playResponseAudio, useResponseAudio } from "./responseAudio/responseAudioStore";
import type { Message } from "./useChatStore";
import type { MessageStreamState } from "./useMessageStreamState";
import { SessionResetDetails } from "./threads/SessionResetDetails";
import { isSessionResetReceipt } from "./threads/sessionDetailsApi";
import { cacheReuseUntilMs } from "./usage/promptCache";

const liveSpeakKey = (promptId?: string) => (promptId ? `live-reply:${promptId}` : undefined);

export const AssistantFooter = React.memo(function AssistantFooter({
  message,
  streamState,
  selectedBot,
  onDelete,
  onAbort,
  turnDurationMs,
  liveQuota = true,
  toolCount = 0,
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
  /** Top-level tool calls this turn made. */
  toolCount?: number;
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
  // Live ticker while streaming; afterwards the durable prompt→reply span
  // (survives reloads), falling back to this session's measured stream time.
  const durationLabel = formatDuration(elapsed ?? turnDurationMs ?? finalElapsed);

  return (
    // Pull the footer up toward the bubble. The parent turn column is
    // `flex flex-col gap-2` (8px), which over-spaces the bubble→meta-row gap;
    // a negative top margin tightens just this block without shrinking the gap
    // between bubbles / tool cards / images above it.
    <div className="@container -mt-1 flex flex-col gap-1.5">
      <div className="px-1 flex flex-wrap items-center gap-x-2 min-w-0 [&>button]:shrink-0 [&>button]:inline-flex [&>button]:items-center [&>button]:justify-center">
        {streamState.isStreaming && elapsed != null ? (
          // TASK-2671: a running turn's bar shows its live elapsed time here.
          <span className="text-caption text-white/36 whitespace-nowrap tabular-nums" title="Time elapsed">
            {durationLabel}
          </span>
        ) : timestamp && (
          <span className="text-caption text-white/36 whitespace-nowrap" title={timestamp.full}>
            {timestamp.short}
          </span>
        )}
        {message.stopped && !streamState.isStreaming && (
          // TASK-1267: one Stopped marker, from turn metadata, live and on reload.
          <span className="text-caption text-amber-200/60 whitespace-nowrap" title="You stopped this turn">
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
            className="p-0.5 rounded text-white/30 hover:text-white/70 transition-colors"
            title="Copy message"
          >
            {copiedMsg ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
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
              storedPlaying ? "text-cyan-300 hover:text-cyan-200" : "text-white/30 hover:text-white/70"
            }`}
            title={storedPlaying ? "Stop reading" : "Read aloud"}
            aria-label={storedPlaying ? "Stop reading message" : "Read message aloud"}
            data-source="saved"
          >
            {storedPlaying ? <Square className="w-3 h-3 fill-current" /> : <Volume2 className="w-3 h-3" />}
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
                    : "text-white/30 hover:text-white/70"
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
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : isSpeaking ? (
                <Square className="w-3 h-3 fill-current" />
              ) : (
                <Volume2 className="w-3 h-3" />
              )}
            </button>
          )}
        <ReplyFoldButton compact />
        {onAbort && (
          <MessageStopButton botId={selectedBot} onAbort={onAbort}
            className="p-0.5 rounded text-red-400/70 hover:text-red-300 transition-colors" />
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
                : "text-white/30 hover:text-red-400/70"
            }`}
            title={confirmDelete ? "Tap again to confirm delete" : "Delete message"}
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
        {!streamState.isStreaming && message.id && isSessionResetReceipt(message.content) && (
          <SessionResetDetails botId={selectedBot} messageId={message.id} />
        )}
      </div>
      {/* TASK-3013: present while live too, so the bar doesn't grow at turn end. */}
      <TurnStats
        model={message.model ?? null}
        durationLabel={durationLabel}
        live={streamState.isStreaming}
        usage={message.tokenUsage ?? null}
        // Only the conversation's newest turn owns a live prompt-cache window.
        cacheUntilMs={liveQuota
          ? cacheReuseUntilMs(message.tokenUsage?.prompt_cache, message.completedAt ?? message.timestamp)
          : null}
        liveQuota={liveQuota}
        quotaSnapshot={message.quotaSnapshot ?? null}
        selectedBot={selectedBot}
        userMessageId={message.replyToMessageId}
        toolCount={toolCount}
      />
    </div>
  );
});
