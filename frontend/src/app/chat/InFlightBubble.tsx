"use client";

import React, { useEffect, useRef, useState } from "react";
import { type BotColorPalette } from "./botColors";
import { useInFlightTurn } from "./useMessageStreamState";
import { AssistantTurn, type AssistantTurnProps } from "./AssistantTurn";
import { StreamingHeightLock } from "./StreamingHeightLock";
import { AssistantFooter } from "./AssistantFooter";
import { BackgroundJobList } from "./BackgroundJobList";
import { ResponseAudioPlayer } from "./responseAudio/ResponseAudioPlayer";
import { liveReplyKey } from "./responseAudio/responseAudioInfo";
import type { Message } from "./useChatStore";
import type { TurnCompaction } from "./messageTypes";
import { compactionMarkers, useLiveCompactionsFor } from "./status/inlineCompaction";
import type { ToolActivityCall } from "./activity/agentActivity";
import type { TurnInterrupt } from "./interruptTimeline";
import { canonicalMessageAuthor, type MessageAuthor } from "./messageAuthor";
import { aggregateLiveChangedFiles } from "./changedFiles/liveChangedFiles";
import { useChatStore } from "./useChatStore";
import { shouldShowInFlightBubble } from "./inFlightGrace";
import { useBotBySlug } from "@/lib/useBots";

interface InFlightBubbleProps {
  botId: string;
  /** Final props replace the data source, not the mounted AssistantTurn. */
  committed?: AssistantTurnProps;
  userMessageId: string | undefined;
  /** When that prompt was sent; the running receipt shows it (TASK-3082). */
  promptTimestamp?: string | number;
  /** The prompt a committed reply answers, and the compactions saved with it. */
  replyToMessageId?: string;
  savedCompactions?: TurnCompaction[];
  scrollKey?: string;
  /** Executing bot author for the in-flight assistant turn. */
  author?: MessageAuthor;
  isSelf?: boolean;
  palette: BotColorPalette | null;
  /** This turn's tool calls (the user message's activity bucket). Rendered
   *  interleaved by AssistantTurn — the SAME renderer the committed path uses,
   *  so streaming and reload are identical. */
  calls?: ToolActivityCall[];
  /** User steering bubbles anchored within this still-streaming assistant turn. */
  interrupts?: TurnInterrupt[];
  renderInterrupt?: (interrupt: TurnInterrupt) => React.ReactNode;
  /**
   * True when a tracked pending agent turn (or the active single-turn resume
   * marker) targets this user message. This is the signal `useInFlightTurn`
   * cannot see on its own: on a *resumed* turn there's no live HTTP stream on
   * this consumer, and a turn that's mid-tools hasn't flushed any prose yet, so
   * `partialResponseByUserMsgId` is empty. Without this the aggregating bubble
   * never appears — only the orphan-rekeyed tool cards render, parentless.
   * MessageList derives it from the pending-turns map it already iterates.
   */
  pendingTurn?: boolean;
  /**
   * Reports this bubble's true rendered content height while streaming. The tail
   * (outside-virtualizer) instance wires this so MessageList can seed the
   * just-committed assistant row's virtualizer estimate with the real streamed
   * height — eliminating the estimate→measure snap that shows on iOS as a
   * turn-end scroll shift. Inside-virtualizer instances leave it unset.
   */
  onHeight?: (h: number) => void;
  /** TASK-3013: the reply has its own transcript row, whose padding already
   *  spaces it from the prompt; skip the in-prompt-row top margin. */
  ownRow?: boolean;
  /** TASK-3227: false where the composer's status notch already says the bot
   *  is working, so the transcript shows no "…" typing bubble. */
  typingDots?: boolean;
  /** `useLatestSpokenId`: this running reply has the audio bar when it is named. */
  latestSpokenId?: string | null;
}

/**
 * Sibling component rendered after a user message to show in-flight progress
 * for that turn — replaces the synthetic `resume-assistant-*` placeholder
 * messages that previously got stuck with `isStreaming: true` when their
 * cleanup events were lost.
 *
 * Visibility is derived from `useInFlightTurn` (live stream / flushed partial)
 * OR'd with the `pendingTurn` prop — the latter covers resumed turns that are
 * live server-side but have no stream on this consumer and no prose flushed
 * yet. MessageList keeps this renderer in the prompt-owned reply slot and
 * supplies `committed` when final data lands, preserving the entire tool tree.
 */
export const InFlightBubble = React.memo(function InFlightBubble({
  botId,
  userMessageId,
  promptTimestamp,
  replyToMessageId,
  savedCompactions,
  scrollKey,
  author,
  isSelf = false,
  palette,
  calls,
  interrupts,
  renderInterrupt,
  pendingTurn = false,
  onHeight,
  committed,
  ownRow = false,
  typingDots = true,
  latestSpokenId,
}: InFlightBubbleProps) {
  const [replyCollapsed, setReplyCollapsed] = useState(false);
  const replyFold = React.useMemo(() => ({
    collapsed: replyCollapsed,
    toggle: () => setReplyCollapsed((value) => !value),
  }), [replyCollapsed]);
  const unfoldReply = React.useCallback(() => setReplyCollapsed(false), []);
  const liveState = useInFlightTurn(botId, committed ? undefined : userMessageId);
  // A reply can be committed a moment before its usage lands; the live list
  // keeps the markers in place until then.
  const liveCompactions = useLiveCompactionsFor(botId, committed ? replyToMessageId : userMessageId);
  const compactions = React.useMemo(
    () => compactionMarkers((committed && savedCompactions) || liveCompactions, !committed),
    [committed, savedCompactions, liveCompactions]);
  // TASK-3013: the stream's end clears its partial before the saved reply
  // mounts. Keep showing what was on screen until the committed props swap in,
  // so the bubble doesn't collapse (and the transcript jump) for that gap.
  const frozenRef = useRef(liveState);
  if (liveState.isInFlight || pendingTurn) frozenRef.current = liveState;
  const state = committed || liveState.isInFlight || pendingTurn
    ? liveState
    : { ...frozenRef.current, isInFlight: false, isErrored: liveState.isErrored };
  const liveChangedFiles = useChatStore((store) => committed ? undefined : store.liveChangedFilesByBot?.[botId]);
  const speechKey = liveReplyKey(userMessageId);
  // TASK-3239: changed files show only in the dock; here they just keep the
  // action bar visible on a reply that has changed files but no text yet.
  const liveFiles = React.useMemo(() => aggregateLiveChangedFiles(liveChangedFiles) ?? undefined, [liveChangedFiles]);
  // Effective in-flight: the hook sees live streams + flushed partials; the
  // prop adds "a pending turn targets this message" (resume / pre-prose tools).
  const isInFlight = !committed && (state.isInFlight || pendingTurn);
  // Admission, not a queue receipt or terminal grace, authorizes typing dots.
  // Phase/reasoning updates cannot blank the live shell. AssistantTurn's existing
  // text/tool model decides where a shell belongs and replaces it with content.
  const liveTyping = isInFlight && (pendingTurn || state.startedAt != null) && !state.isErrored;
  // TASK-3013: when the stream ends before the saved reply mounts, the bubble
  // stays up (grace below) but the dots must too; dropping them collapsed the
  // row to 0 px for ~200 ms before the reply arrived. Keep the last live value
  // until committed props swap the whole turn in one frame.
  const lastTypingRef = useRef(liveTyping);
  if (isInFlight || state.isErrored) lastTypingRef.current = liveTyping;
  const showTyping = typingDots && (isInFlight ? liveTyping : lastTypingRef.current && !state.isErrored);

  // The live stream flushes content at up to 60Hz (one rAF per token batch).
  // Re-parsing the *entire* growing message through ReactMarkdown that often is
  // the dominant streaming CPU cost — O(n) parse per frame, O(n^2) per turn
  // (measured ~27% of a core at 1.8k chars, climbing). Throttle the text we
  // hand to markdown to ~7Hz; the 60Hz re-renders stay cheap because
  // <StreamingMarkdown> is memoized on `content`.
  const rawContent = state.content || "";
  const latestRef = useRef(rawContent);
  latestRef.current = rawContent;
  const [throttledContent, setThrottledContent] = useState(rawContent);
  useEffect(() => {
    if (!isInFlight) {
      setThrottledContent(latestRef.current);
      return;
    }
    const id = setInterval(() => {
      setThrottledContent((prev) => (prev === latestRef.current ? prev : latestRef.current));
    }, 150);
    return () => clearInterval(id);
  }, [isInFlight]);

  // Provisional message for the live action bar: no id yet, so fork and delete
  // stay hidden; copy and read aloud use the text received so far.
  // TASK-3082: the prompt's time and the bot's configured model fill the
  // receipt's reserved line until the turn reports its own model and usage.
  const configuredModel = useBotBySlug(botId).bot?.default_model ?? null;
  const askedAt = promptTimestamp ?? (state.startedAt != null ? new Date(state.startedAt).toISOString() : undefined);
  const liveMessage = React.useMemo<Message>(() => ({
    role: "assistant", content: throttledContent, replyToMessageId: userMessageId, timestamp: askedAt, model: configuredModel,
  }), [throttledContent, userMessageId, askedAt, configuredModel]);
  // Always streaming, including the iteration-gap grace: duration and finish
  // time belong to the saved reply's bar.
  const liveStreamState = React.useMemo(() => ({ isStreaming: true, startedAt: state.startedAt }), [state.startedAt]);

  // Iteration-gap grace period.
  //
  // For multi-iteration agent bots (Claude Code, Codex, etc.) every
  // round-trip is a separate HTTP stream. Between iterations there is a
  // brief window where:
  //   - the previous stream has flipped to status="idle"
  //   - the previous turn's `turn_complete` event has cleared the partial
  //     (ChatUI.tsx ~line 1011)
  //   - the next iteration's stream has not yet been registered
  // In that window `useInFlightTurn` returns isInFlight=false, this
  // component returns null, the parent virtual row shrinks, the
  // virtualizer recalculates totalSize, and every row below (notably
  // AgentActivityRow inside the same user-message row, plus any later
  // rows) visibly jumps. The user sees the bubble "flicker in and out"
  // mid-tool-stream and the tool calls shift.
  //
  // To absorb that gap without changing the cross-cutting partial-clear
  // semantics, keep the bubble mounted for a short grace period after
  // isInFlight goes false. If a new iteration starts within the window,
  // the bubble was never removed — no remount, no height jolt, no shift.
  // Final committed props supersede the grace immediately; they do not depend
  // on its timer and cannot leak a stale live bubble.
  const INTER_ITERATION_GRACE_MS = 400;
  const [graceActive, setGraceActive] = useState(false);
  const wasInFlightRef = useRef(isInFlight);
  useEffect(() => {
    if (isInFlight) {
      wasInFlightRef.current = true;
      setGraceActive(false);
      return;
    }
    if (!wasInFlightRef.current) return;
    setGraceActive(true);
    const id = setTimeout(() => {
      wasInFlightRef.current = false;
      setGraceActive(false);
    }, INTER_ITERATION_GRACE_MS);
    return () => clearTimeout(id);
  }, [isInFlight]);

  // Effects run after React commits. On the first render where isInFlight
  // becomes false, graceActive is therefore still false; hiding here used to
  // paint one blank frame before the terminal assistant row committed. Preserve
  // the bubble that was already on screen for that render, then let the timed
  // grace above own subsequent inactive frames.
  const showBubble = shouldShowInFlightBubble({
    isInFlight,
    graceActive,
    wasInFlight: wasInFlightRef.current,
  });
  if (!committed && !showBubble) return null;

  // Delegate to the single turn renderer — identical to the committed path.
  // Wrap in StreamingHeightLock so the live bubble's height is monotonic:
  // streaming markdown re-parses partial code fences / tables every batch and
  // momentarily SHRINKS, which the locked scroll anchor chases (the flash).
  // The lock masks those transient downward blips (grow-only floor), released
  // when committed props arrive, without unmounting the body.
  return (
    <div className={committed || ownRow ? undefined : "mt-2"}>
      <StreamingHeightLock active={!committed && showBubble} onContentHeight={onHeight} resetKey={replyCollapsed}>
        <AssistantTurn {...(committed ?? {
          scrollKey,
          content: throttledContent,
          reasoning: state.reasoning,
          reasoningSegments: state.reasoningSegments,
          calls: calls || [],
          interrupts,
          renderInterrupt,
          streaming: true,
          showTyping,
          botId,
          author: author ?? canonicalMessageAuthor("bot", botId),
          isSelf,
          palette,
          // TASK-2671: the running reply shows the same action bar as a finished
          // one. The leading slot mirrors the committed footer's optional
          // credential card, so the bar keeps its React position (and state)
          // when final props arrive instead of remounting.
          bubbleFooter: <ResponseAudioPlayer messageId={speechKey} palette={palette} latest={!!speechKey && speechKey === latestSpokenId} />,
          footer: throttledContent.trim() || liveFiles ? (
            <>{null}<AssistantFooter message={liveMessage} streamState={liveStreamState} selectedBot={botId} /></>
          ) : null,
        })} compactions={compactions} replyFold={replyFold} />
      </StreamingHeightLock>
      {/* Outside the height lock, so a job that ends gives its row back at once. */}
      {!committed && calls && <BackgroundJobList botId={botId} calls={calls} onReveal={unfoldReply} />}
    </div>
  );
});

InFlightBubble.displayName = "InFlightBubble";
