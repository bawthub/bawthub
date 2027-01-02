"use client";

/**
 * THE single renderer for an assistant turn — used by BOTH the committed path
 * (MessageList → a stored assistant message) and the streaming path
 * (InFlightBubble → ephemeral live state). There is intentionally no second
 * way to draw a turn: both callers normalize to `{ content, calls, streaming }`
 * and hand it here, so streaming and reload are pixel-identical by construction.
 *
 * Layout: one avatar for the turn, then `buildParts(content, calls)` rendered in
 * order — assistant text segments as bubbles, tool calls as the existing
 * `AgentActivityRow` blocks between them (text → tools → text → tools). A turn
 * with no tool offsets collapses to a single bubble (legacy/plain chat).
 *
 * Why content stays a prop instead of being read from the store: streaming
 * content is deliberately ephemeral (see InFlightBubble — stuffing it into the
 * store as placeholder messages caused stuck `isStreaming` rows). We unify the
 * VIEW, not the data source.
 */
import React from "react";
import InfoTip from "@/app/_components/InfoTip";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { emojiizeText, sanitizeMessageContent, hasPotentiallyWideMarkdown } from "@/lib/chatUtils";
import { MessageAuthorHeader } from "./MessageAuthorHeader";
import { GutterRow } from "./GutterRow";
import { getBubbleShapeClass, bubbleStyle, typingStyle, type BotColorPalette } from "./botColors";
import { InterruptedHere } from "./heard/InterruptedHere";
import { sliceHeard, type HeardSegment } from "./heard/heardReply";
import type { MessageAuthor } from "./messageAuthor";
import type { Message } from "./messageTypes";
import { NarratorBubble } from "./narrator/NarratorBubble";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { GroupedToolCards } from "./GroupedToolCards";
import { BrowsePaneContext } from "./browse/browsePane";
import { BrowseCallPlace } from "./browse/BrowseSessionsProvider";
import { isBrowseCall, placeBrowseCalls } from "./browse/browseSessions";
import { ReplyFoldContext, ReplyFoldPreview, type ReplyFoldState } from "./ReplyFold";
import AgentReportCard from "./agentDock/AgentReportCard";
import { AgentReportOwnsResponseContext, ChildToolCallsContext } from "./toolMeta";
import { ReasoningLane } from "./ReasoningLane";
import { useReasoningWindowMode } from "./reasoning/reasoningWindowMode";
import { reasoningSegmentsFromCalls, type ReasoningSegment } from "./interleave";
import { FinalAnswerContext, finalAnswer } from "./responseAudio/finalAnswer";
import { buildTurnModel, needsTrailingShell, type TurnRenderItem } from "./turnModel";
import { QuestionRecord } from "./InlineQuestion";
import { ResponseBoundary } from "./ResponseDivider";
import { isAskUserQuestionCall } from "./toolIdentity";
import type { TurnInterrupt } from "./interruptTimeline";
import { CompactionChip } from "./status/InlineCompactionStatus";
import type { CompactionMarker } from "./status/inlineCompaction";
import { useToolCardDensityResolver } from "./useToolCardDensity";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import type { ToolActivityCall } from "./activity/agentActivity";
import type { MessageAttachment } from "./useChatStore";
import { imageAttachments } from "./useChatStore";
import AttachmentChip from "./AttachmentChip";

const ASSISTANT_BODY_BASE_CLASS =
  "markdown-body chat-markdown break-words [overflow-wrap:anywhere] font-medium text-white [text-shadow:0_1px_0_rgba(0,0,0,0.35)]";

/** Markdown body for one text segment.
 *
 *  Highlighting is ALWAYS on — streaming and committed render identically, so
 *  code blocks don't re-highlight (color-pop) at the turn-end handoff. This is
 *  the whole point of the single renderer: no streaming/committed divergence.
 *
 *  The old per-frame-highlight cost concern doesn't apply: this is memoized on
 *  `text`, and the streaming caller throttles the text it feeds to ≤7Hz (see
 *  InFlightBubble), so highlight runs at most a handful of times per second on
 *  the growing segment — never the 60Hz hot path that motivated gating it off. */
const SegmentBody = React.memo(function SegmentBody({
  text,
  sizeClass,
  scrollKey,
  scrollAlias,
  streaming = false,
}: {
  text: string;
  sizeClass: string;
  scrollKey?: string;
  scrollAlias?: string;
  streaming?: boolean;
}) {
  return (
    <div data-scroll-anchor={scrollKey} data-scroll-anchor-alias={scrollAlias}>
      <RichMarkdown content={text} htmlCards="inline" streaming={streaming} className={`${ASSISTANT_BODY_BASE_CLASS} ${sizeClass}`} />
    </div>
  );
});

/** One assistant text bubble (the shell shared by every segment). TASK-3062:
 *  the author's name sits once at the top of the turn, and reasoning is a row
 *  in the turn's work list, so the bubble holds only the answer. */
function Bubble({
  palette,
  isSelf,
  wide,
  bubblePadding,
  last,
  noTools,
  children,
}: {
  palette: BotColorPalette | null;
  isSelf: boolean;
  wide?: boolean;
  bubblePadding: string;
  /** The reply's last bubble sits flush on the row below it. */
  last?: boolean;
  /** Mark the corner: the reply claims work, but no tool call was recorded. */
  noTools?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={`relative ${isSelf ? "self-end" : "self-start"} ${wide ? "w-full" : "inline-block max-w-full"}`}>
      <div
        data-assistant-bubble
        className={`relative ${wide || last ? "w-full" : "inline-block max-w-full"} overflow-hidden ${bubblePadding} text-left ${palette ? `ring-1 ring-inset ring-slate-950/45 ${getBubbleShapeClass(isSelf)}` : ""}`}
        style={palette ? bubbleStyle(palette, false) : undefined}
      >
        {/* Marks of a reply being read aloud, drawn behind its text (ReplyReader). */}
        <div data-read-mark aria-hidden="true" className="pointer-events-none absolute inset-0" />
        <div className="relative z-10 min-w-0">{children}</div>
      </div>
      {noTools && (
        // Sits in the corner padding, and its tap area hangs past the bubble's
        // edge, so it takes no room and covers no words.
        <InfoTip
          text="No tool calls recorded. This may be a false alarm. Some replies don't need tools."
          className="absolute -bottom-2 -right-2 z-20"
          icon={<span aria-hidden="true" className="-translate-x-0.5 -translate-y-1.5">?</span>}
          buttonClassName="h-7 w-7 rounded-full text-caption font-semibold leading-none text-white opacity-65 hover:opacity-100 focus:opacity-100"
        />
      )}
    </div>
  );
}

export interface AssistantTurnProps {
  /** Pane-local live/committed identity, independent of the assistant row id. */
  scrollKey?: string;
  scrollAlias?: string;
  content: string;
  /** Model reasoning ("thinking") for this turn — rendered separately from
   *  `content` (TASK-301). Used as the flattened history/resume fallback when
   *  offset-stamped segments are unavailable. */
  reasoning?: string;
  /** Offset-stamped reasoning runs (TASK-301 follow-up). When present, each run
   *  renders by the bubble/tool it preceded. Live streams retain these through
   *  the committed handoff; a cold history load has only flattened reasoning. */
  reasoningSegments?: ReasoningSegment[];
  calls: ToolActivityCall[];
  streaming: boolean;
  /** The server's flag on a finished turn (Message.noToolsRecorded). */
  noToolsRecorded?: boolean;
  /** The live host authorizes the original typing dots after admission, never
   * for queue/terminal grace. Other renderers retain their existing default. */
  showTyping?: boolean;
  /** Bot whose turn this is — used to look up the finished agent batch for the
   *  inline turn-end summary chip. Optional so non-agent callers can omit it. */
  botId?: string | null;
  /** Canonical assistant author. The renderer remains role-driven; this controls
   * visible identity, avatar, and palette. */
  author: MessageAuthor;
  isSelf?: boolean;
  palette: BotColorPalette | null;
  /** Footer slot (timestamp/copy/tokens for committed, elapsed for streaming). */
  footer?: React.ReactNode;
  replyFold?: ReplyFoldState;
  /** Server-known image attachments the bot produced this turn (e.g. Playwright
   *  screenshots persisted to the media store). Committed/reload path only —
   *  the streaming caller leaves this undefined. */
  attachments?: MessageAttachment[];
  /** Opens the shared lightbox for an attachment grid. */
  onOpenLightbox?: (attachments: MessageAttachment[], index: number) => void;
  /** Mid-turn user steering bubbles anchored to assistant-content offsets. */
  interrupts?: TurnInterrupt[];
  /** Renders one anchored interrupt with the transcript's canonical user bubble. */
  renderInterrupt?: (interrupt: TurnInterrupt) => React.ReactNode;
  /** A spoken reply the user talked over: pieces that join into `content` (TASK-3893). */
  heard?: { messageId: string; segments: HeardSegment[] };
  /** What Narrator said of this reply on a call, between its steps (TASK-4865). */
  narration?: readonly Message[];
  /** Compactions during this turn, each drawn where it happened. */
  compactions?: readonly CompactionMarker[];
}

function AssistantTurnImpl({
  scrollKey,
  scrollAlias,
  content,
  reasoning,
  reasoningSegments,
  calls,
  streaming,
  noToolsRecorded,
  showTyping = true,
  botId,
  author,
  isSelf = false,
  palette,
  footer,
  replyFold,
  attachments,
  onOpenLightbox,
  interrupts = [],
  renderInterrupt,
  compactions,
  heard,
  narration,
}: AssistantTurnProps) {
  const bubbleSize = useChatBubbleSizeClasses();
  // One shared turn model powers full chat and compact timeline cards. This is
  // the only normalization point for text/tool ordering and sub-agent nesting.
  const { items: renderItems, childrenByParent, responseScope } =
    buildTurnModel({ content, calls, streaming, botId, interrupts, compactions, narration });

  // Read only by a turn that browsed, so a new step draws no other turn again.
  const browsePane = calls.some(isBrowseCall) ? React.use(BrowsePaneContext) : null;
  const browsed = browsePane && placeBrowseCalls(renderItems, browsePane.data);

  // Read at a tap on the speaker, so a growing reply doesn't render it again.
  const itemsRef = React.useRef(renderItems);
  React.useEffect(() => { itemsRef.current = renderItems; });
  const getAnswer = React.useCallback(() => finalAnswer(itemsRef.current), []);

  // Global tool-card density (composer popup → "Tool cards: Min / Med / Full").
  // The interleaved cards lost their per-group segmented control, so this single
  // preference is the one place that drives minimized / preview / full. Each
  // card can still be toggled individually (it escapes the group locally).
  // Auto (TASK-2834) resolves each card by its tool family.
  const { densityFor } = useToolCardDensityResolver();
  const [reasoningMode] = useReasoningWindowMode();

  // TASK-3062: the turn's work (thinking and tool steps, in order) sits on one
  // 2 px rail in the bot's accent colour. typingColor is the palette's
  // saturated mid-light tone (lightness floored at 0.65, so dark bot colours
  // stay visible); accentColor is near-white and read as grey on the rail.
  const railColor = palette?.typingColor
    ? `color-mix(in srgb, ${palette.typingColor} 30%, transparent)`
    : "rgba(255,255,255,0.16)";

  // Legacy asks without an SDK id may match their record by turn only when the
  // turn holds a single ask (see questionForCall).
  const askCount = calls.filter(isAskUserQuestionCall).length;
  // TASK-3102: the run being written right now (live and still the last thing
  // in the reply) shows as the live block; as soon as answer text follows it,
  // it is the one-line "Thought" row it stays at commit (TASK-3013).
  const thoughtLane = (key: string, t: { text: string; streaming: boolean }, writing = false): React.ReactNode => (
    <ReasoningLane key={key} reasoning={t.text} hasContent streaming={false} pane={{ turnStreaming: streaming, runStreaming: writing && t.streaming }} botId={botId}
      turnKey={scrollAlias ?? scrollKey} index={Number(key.slice("think-".length))} />
  );

  // Consecutive same-name tool calls pair into a compact 2-column grid
  // (grouping + skip rules live in ./toolGrouping, shared with AgentActivityRow
  // and the subagent body via <GroupedToolCards>).

  // Render one interleave item. Text bubbles ALWAYS carry the name header now and
  // host their preceding reasoning as a nested `thought` (TASK-301 nest). Tool
  // runs are sub-indents — no header, no avatar (the gutter spacer aligns them).
  // `isLast` drives the streaming blink cursor on the final bubble.
  // Narrator's words are beside the reply: what is last, or whether it is blank, goes by the reply's own.
  const replyItems = renderItems.filter((item) => item.kind !== "narration");
  const lastItem = replyItems.at(-1);
  let lastTextIndex = -1;
  for (let i = renderItems.length - 1; i >= 0; i--) {
    if (renderItems[i].kind === "text") { lastTextIndex = i; break; }
  }
  const blankLiveTurn = streaming && calls.length === 0 &&
    replyItems.every((item) => item.kind === "text" && !item.text.trim());
  const fold = replyFold && lastTextIndex !== -1 && !blankLiveTurn && content.trim() ? replyFold : null;
  /** The browser session's card, or the link to it, drawn in place of a call's own card. */
  const stands = (call: ToolActivityCall) => { const place = browsed?.get(call); return place && place.kind !== "own" ? place : undefined; };
  const renderItem = (item: TurnRenderItem, i: number, followed = false): React.ReactNode => {
    const isLast = item === lastItem;
    if (item.kind === "text") {
      const text = emojiizeText(sanitizeMessageContent(item.text));
      const wide = hasPotentiallyWideMarkdown(text);
      return (
        <Bubble key={`seg-${item.start}`} palette={palette} isSelf={isSelf} wide={wide} bubblePadding={bubbleSize.bubblePadding}
          last={i === lastTextIndex} noTools={noToolsRecorded && !streaming && i === lastTextIndex}>
          {fold?.collapsed ? i === lastTextIndex && (
            <div className={bubbleSize.assistantBody} data-scroll-anchor={scrollKey && `${scrollKey}:reply-preview`} data-scroll-anchor-alias={scrollAlias && `${scrollAlias}:reply-preview`}>
              <ReplyFoldPreview text={emojiizeText(sanitizeMessageContent(content))} expand={fold.toggle} />
            </div>
          ) : heard ? sliceHeard(heard.segments, item.start, item.text.length).map((piece, p) => (
            // Unheard text sits on its own dark panel, so it reads on any bubble color.
            <div key={p} data-unheard={piece.heard ? undefined : ""} className={piece.heard ? undefined : "my-1.5 rounded-lg bg-black/60 px-2.5 py-1.5"}>
              {piece.cutHere && botId && <InterruptedHere botId={botId} messageId={heard.messageId} />}
              <div className={piece.heard ? undefined : "opacity-90"}>
                <SegmentBody text={emojiizeText(sanitizeMessageContent(piece.text))} sizeClass={bubbleSize.assistantBody} scrollKey={scrollKey ? `${scrollKey}:text:${item.start}:${p}` : undefined} />
              </div>
            </div>
          )) : <SegmentBody text={text} sizeClass={bubbleSize.assistantBody} scrollKey={scrollKey ? `${scrollKey}:text:${item.start}` : undefined} scrollAlias={scrollAlias ? `${scrollAlias}:text:${item.start}` : undefined} streaming={Boolean(streaming && isLast)} />}
          {!fold?.collapsed && streaming && isLast && (
            // TASK-3013: overlaid at the text's end corner, not on its own line,
            // so the bubble doesn't shrink by a line when the reply is saved.
            <span aria-hidden="true" className="pointer-events-none absolute bottom-0.5 right-0 w-2 h-4 animate-blink" style={typingStyle(palette, false)} />
          )}
        </Bubble>
      );
    }
    if (item.kind === "interrupt") {
      return renderInterrupt?.(item.interrupt) ?? null;
    }
    if (item.kind === "compaction") {
      // Stays mounted from start to result, so screen readers hear both.
      return (
        <div key={item.compaction.key} role={streaming ? "status" : undefined} className="pb-2">
          <CompactionChip state={item.compaction.state} />
        </div>
      );
    }
    if (item.kind === "narration") {
      return (
        <GutterRow key={`narration-${item.lines[0]!.id}`} showAvatar={false} author={author} isSelf={isSelf} palette={palette}>
          <NarratorBubble lines={item.lines} />
        </GutterRow>
      );
    }
    if (item.kind === "agentReport") {
      // Completion report at the slot right after its agents. Renders nothing
      // until one of them finishes; the frame adds the gutter row only then.
      return botId ? (
        <AgentReportCard
          key={item.key}
          botId={botId}
          calls={item.calls}
          frame={(card) => (
            <GutterRow showAvatar={false} author={author} isSelf={isSelf} palette={palette}>
              {card}
            </GutterRow>
          )}
        />
      ) : null;
    }
    if (item.kind === "question") {
      // Answered record at its own timeline slot. Pending asks render nothing
      // here (the docked picker owns them); the frame adds the gutter row only
      // when a record exists, so no empty row is left behind. When the ask opens
      // its LLM response, that response's divider sits at this slot too.
      return (
        <React.Fragment key={`question-${item.key}`}>
          <ResponseBoundary
            call={item.call}
            scope={responseScope}
            minimal={densityFor(item.call.name) === "minimal"}
            frame={(line) => (
              <GutterRow showAvatar={false} author={author} isSelf={isSelf} palette={palette}>
                {line}
              </GutterRow>
            )}
          />
          <QuestionRecord
            askCall={item.call}
            selectedBot={botId ?? ""}
            allowTurnFallback={askCount === 1}
            frame={(record) => (
              <GutterRow showAvatar={false} author={author} isSelf={isSelf} palette={palette}>
                {record}
              </GutterRow>
            )}
          />
        </React.Fragment>
      );
    }
    // An Agent/Workflow card owns its own bracket-into-title frame, so a run
    // that is entirely agent containers must NOT also get the toolrun bracket +
    // left padding — otherwise the two strokes double up and sit 16px apart
    // (TASK-344). Mixed runs keep the normal bracket.
    const isAgentRun = item.calls.every(
      (rc) => rc.call.name === "Agent" || rc.call.name === "Workflow"
        || (rc.call.name === "SendMessage" && !!rc.call.toolUseId && !!childrenByParent.get(rc.call.toolUseId)?.length),
    );
    return (
      <div key={`run-${item.calls[0]?.key ?? i}`} className="relative" data-agent-run={isAgentRun || undefined}>
        <GroupedToolCards
          items={item.calls}
          getName={(rc) => (stands(rc.call) ? rc.key : rc.call.name)}
          getKey={(rc) => rc.key}
          getCall={(rc) => rc.call}
          responseScope={responseScope}
          minimalDivider={(rc) => densityFor(rc.call.name) === "minimal"}
          followed={followed}
          renderCard={({ call }, cardFollowed) => {
            const place = stands(call);
            if (place) return <BrowseCallPlace place={place} />;
            const density = densityFor(call.name);
            return <ClaudeToolCallCard call={call} defaultExpanded={density === "expanded"} groupViewLevel={density} followed={cardFollowed} />;
          }}
        />
      </div>
    );
  };

  // The in-flight / placeholder bubble — hosts the live thought before any answer
  // text exists, plus typing dots while streaming (an ellipsis on the rare
  // committed-but-empty turn).
  const shellBubble = (key: string): React.ReactNode => (
    <Bubble key={key} palette={palette} isSelf={isSelf} bubblePadding={bubbleSize.bubblePadding}>
      {streaming ? (
        <div data-typing-indicator role="status" aria-label="Typing" className="flex gap-1 py-1">
          <span className="w-2 h-2 rounded-full animate-bounce" style={typingStyle(palette, false)} />
          <span className="w-2 h-2 rounded-full animate-bounce [animation-delay:150ms]" style={typingStyle(palette, false)} />
          <span className="w-2 h-2 rounded-full animate-bounce [animation-delay:300ms]" style={typingStyle(palette, false)} />
        </div>
      ) : (
        <div className={`${ASSISTANT_BODY_BASE_CLASS} ${bubbleSize.assistantBody}`}>...</div>
      )}
    </Bubble>
  );

  // The turn's body as rows, in reading order (TASK-3062): the work (thinking
  // and tool runs, in the order they happened) on one rail, the answer bubbles,
  // and their interleaved records. Each reasoning run becomes a "Thought" row
  // before the first item at or after its content offset; runs after all
  // content fold into the row before the last answer, so the committed
  // position is stable. Without offsets it sits before the first answer text.
  type ColumnRow = { key: string; rail?: boolean; standalone?: boolean; node: React.ReactNode };
  type Thought = { text: string; streaming: boolean };
  const buildColumn = (): ColumnRow[] => {
    const segs =
      reasoningSegments && reasoningSegments.length > 0
        ? [...reasoningSegments].sort((a, b) => a.offset - b.offset)
        : reasoningSegmentsFromCalls(reasoning, calls);
    const rows: ColumnRow[] = [];
    const push = (node: React.ReactNode, opts: { rail?: boolean; standalone?: boolean } = {}) => {
      if (node == null) return;
      rows.push({
        key: React.isValidElement(node) && node.key != null ? String(node.key) : `row-${rows.length}`,
        ...opts,
        node,
      });
    };

    // TASK-3102: every thought is its own row, never merged, in time order.
    // A run stamped with `tools` goes before the first tool call that started
    // after it (or answer text written after it); unstamped runs use the text
    // offset alone. `at` keys are "item:call position in its run".
    const thoughtsAt = new Map<string, Array<Thought & { key: string }>>();
    let trailing: Array<Thought & { key: string }> = [];
    const place = (slot: string | null, t: Thought & { key: string }) => {
      if (slot === null) trailing.push(t);
      else thoughtsAt.set(slot, [...(thoughtsAt.get(slot) ?? []), t]);
    };
    if (segs) {
      const liveIdx = streaming ? segs.length - 1 : -1;
      segs.forEach((seg, si) => {
        const t = { text: seg.text, streaming: si === liveIdx, key: `think-${si}` };
        let ordinal = 0;
        let slot: string | null = null;
        for (let i = 0; i < renderItems.length && slot === null; i++) {
          const it = renderItems[i];
          if (it.kind === "toolrun") {
            for (let c = 0; c < it.calls.length; c++, ordinal++) {
              // An unstamped live run waits for answer text (keeps the dots shell).
              if (seg.tools !== undefined ? ordinal >= seg.tools : !t.streaming && it.start >= seg.offset) { slot = `${i}:${c}`; break; }
            }
          } else if (it.kind !== "interrupt" && it.kind !== "compaction" && it.kind !== "narration" && it.start >= seg.offset && (seg.tools === undefined || ordinal >= seg.tools)) {
            slot = `${i}:0`;
          }
        }
        // Only the run still last in the reply is being written.
        place(slot, slot === null ? t : { ...t, streaming: false });
      });
    } else if (reasoning && reasoning.trim().length > 0) {
      // Before the first answer text (TASK-3013); none yet: trailing.
      // Same key as the first run it becomes once a call arrives (TASK-3957).
      const at = renderItems.findIndex((it) => it.kind === "text");
      place(at === -1 ? null : `${at}:0`, { text: reasoning, streaming, key: "think-0" });
    }
    // Settled reasoning after all content belongs just before the final answer.
    if (trailing.length && !streaming && lastTextIndex !== -1) {
      const slot = `${lastTextIndex}:0`;
      thoughtsAt.set(slot, [...(thoughtsAt.get(slot) ?? []), ...trailing]);
      trailing = [];
    }
    // TASK-4149: Hide leaves thoughts out here, not in the lane, so they leave no
    // empty rail and don't split a tool run. The typing dots still follow them.
    const hasTrailingThought = trailing.length > 0;
    if (reasoningMode === "hidden") {
      thoughtsAt.clear();
      trailing = [];
    }
    const pushThoughts = (ts: Array<Thought & { key: string }> | undefined) => {
      for (const t of ts ?? []) push(thoughtLane(t.key, t, t.streaming && !!streaming), { rail: true });
    };

    if (replyItems.length === 0 || blankLiveTurn) {
      renderItems.forEach((item, i) => { if (item.kind === "narration") push(renderItem(item, i), { standalone: true }); });
      // Whitespace/phase/reasoning are not answer text. Keep the original dots
      // in the first text slot, including until throttled markdown is visible.
      // Matching its key avoids remounting the bubble on the first real token.
      pushThoughts(trailing);
      if (streaming && showTyping) push(shellBubble("seg-0"));
      return rows;
    }

    renderItems.forEach((item, i) => {
      pushThoughts(thoughtsAt.get(`${i}:0`));
      if (item.kind === "text") {
        if (fold?.collapsed && i !== lastTextIndex) return;
        push(renderItem(item, i));
      } else if (item.kind === "toolrun") {
        // Split the run wherever a thought sits between its calls.
        let from = 0;
        for (let c = 1; c <= item.calls.length; c++) {
          const between = c < item.calls.length ? thoughtsAt.get(`${i}:${c}`) : undefined;
          if (c < item.calls.length && !between) continue;
          const part = { ...item, calls: item.calls.slice(from, c).filter(({ call }) => browsed?.get(call)?.kind !== "hidden") };
          const followed = c < item.calls.length || item !== lastItem || hasTrailingThought;
          if (part.calls.length) push(renderItem(part, i, followed), { rail: true });
          pushThoughts(between);
          from = c;
        }
      } else {
        push(renderItem(item, i), { standalone: true });
      }
    });
    pushThoughts(trailing);
    // ONE trailing shell (see needsTrailingShell). A stable key keeps it mounted
    // as reasoning starts after a steer, instead of remounting it.
    if (streaming && showTyping && needsTrailingShell({ streaming, items: replyItems, hasTrailingThought })) {
      push(shellBubble("trailing-shell"));
    }
    return rows;
  };

  // Consecutive rail rows share one rail; everything else is its own row in
  // the content column (aligned past the avatar on desktop).
  const columnRows = buildColumn();
  type Block = { key: string; rail: boolean; standalone: boolean; rows: ColumnRow[] };
  const blocks: Block[] = [];
  for (const row of columnRows) {
    const prev = blocks[blocks.length - 1];
    if (row.rail && prev?.rail) prev.rows.push(row);
    else blocks.push({ key: row.key, rail: !!row.rail, standalone: !!row.standalone, rows: [row] });
  }
  const hasHead = columnRows.length > 0 || !!attachments?.length || !!footer;

  return (
    <ChildToolCallsContext.Provider value={childrenByParent}>
    <AgentReportOwnsResponseContext.Provider value={!!botId}>
    <div className={`group flex ${isSelf ? "justify-end" : "justify-start"}`}>
      <div data-assistant-turn className="w-full max-w-[96%] flex flex-col gap-[5px]">
        {hasHead && (
          // One author header per turn, above everything the turn owns.
          <GutterRow kind="author" showAvatar author={author} isSelf={isSelf} palette={palette} align="center">
            <MessageAuthorHeader
              author={author}
              palette={palette}
              showCompactAvatar={!!palette}
              className="floating-glass-surface chat-author-tab relative z-20 w-fit justify-start rounded-full border px-2 py-0.5 uppercase"
            />
          </GutterRow>
        )}
        {blocks.map((block) => block.standalone ? (
          <React.Fragment key={block.key}>{block.rows[0].node}</React.Fragment>
        ) : (
          <GutterRow key={block.key} kind={block.rail ? "work" : "bubble"} showAvatar={false} author={author} isSelf={isSelf} palette={palette}>
            {block.rail ? (
              // mt-0.5 adds 2px to the 5px turn gap above the tools; mb-2.5 gives the
              // reply bubble below a real gap (TASK-3219), close to message spacing.
              <div data-turn-work className="mt-0.5 mb-2.5 flex flex-col gap-[5px] border-l-2 pl-2.5" style={{ borderColor: railColor }}>
                {block.rows.map((row) => <React.Fragment key={row.key}>{row.node}</React.Fragment>)}
              </div>
            ) : block.rows[0].node}
          </GutterRow>
        ))}
        {attachments && attachments.length > 0 && (
          <GutterRow showAvatar={false} author={author} isSelf={isSelf} palette={palette}>
            <div className="flex flex-wrap gap-2 self-start">
              {/* TASK-847: images → thumbnail + lightbox (indexed over images
                  only); files → AttachmentChip. */}
              {(() => {
                const images = imageAttachments(attachments);
                return attachments.map((att) => {
                  if (att.kind !== "image") {
                    return <AttachmentChip key={att.assetId} attachment={att} />;
                  }
                  const i = images.indexOf(att);
                  return (
                    <button
                      type="button"
                      key={att.assetId}
                      onClick={() => onOpenLightbox?.(images, i)}
                      className="block rounded-lg border border-white/10 overflow-hidden hover:border-white/25 transition-colors cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-blue-400/50"
                      aria-label={`Open screenshot ${i + 1} of ${images.length}`}
                    >
                      <img
                        src={att.urls.thumb ?? att.urls.original}
                        alt={`Screenshot ${i + 1}`}
                        width={att.width ?? undefined}
                        height={att.height ?? undefined}
                        className="block max-w-[200px] max-h-[200px] object-cover"
                        loading="lazy"
                        draggable={false}
                      />
                    </button>
                  );
                });
              })()}
            </div>
          </GutterRow>
        )}
        {footer && (
          <GutterRow showAvatar={false} author={author} isSelf={isSelf} palette={palette}>
            {/* Same full content column as the tool cards; stats stay inside it. */}
            <div className="w-full min-w-0">
              <ReplyFoldContext.Provider value={fold && {
                ...fold,
                scrollKey: scrollKey && `${scrollKey}:reply-fold`,
                scrollAlias: scrollAlias && `${scrollAlias}:reply-fold`,
              }}>
                <FinalAnswerContext.Provider value={getAnswer}>{footer}</FinalAnswerContext.Provider>
              </ReplyFoldContext.Provider>
            </div>
          </GutterRow>
        )}
      </div>
    </div>
    </AgentReportOwnsResponseContext.Provider>
    </ChildToolCallsContext.Provider>
  );
}

export const AssistantTurn = React.memo(AssistantTurnImpl);
