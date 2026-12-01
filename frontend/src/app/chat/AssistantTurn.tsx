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
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { emojiizeText, sanitizeMessageContent, hasPotentiallyWideMarkdown } from "@/lib/chatUtils";
import { BotAvatar } from "./BotAvatar";
import { MessageAuthorHeader } from "./MessageAuthorHeader";
import { useIsOpsApprover } from "./OpsApproverBadge";
import { getBubbleShapeClass, bubbleStyle, typingStyle, type BotColorPalette } from "./botColors";
import type { MessageAuthor } from "./messageAuthor";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { GroupedToolCards } from "./GroupedToolCards";
import { ReplyFoldContext, ReplyFoldPreview, type ReplyFoldState } from "./ReplyFold";
import AgentReportCard from "./agentDock/AgentReportCard";
import { AgentReportOwnsResponseContext, ChildToolCallsContext } from "./toolMeta";
import { ReasoningLane } from "./ReasoningLane";
import type { ReasoningSegment } from "./interleave";
import { buildTurnModel, needsTrailingShell, type TurnRenderItem } from "./turnModel";
import { QuestionRecord } from "./InlineQuestion";
import { ResponseBoundary } from "./ResponseDivider";
import { isAskUserQuestionCall } from "./toolIdentity";
import type { TurnInterrupt } from "./interruptTimeline";
import { shouldRenderInlineReasoning } from "./reasoning/activeReasoning";
import { usePreference } from "@/lib/preferences";
import {
  TOOL_CARD_DENSITY_KEY,
  DEFAULT_TOOL_CARD_DENSITY,
  type ToolCardDensity,
} from "./toolCardDensity";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import type { ToolActivityCall } from "./activity/agentActivity";
import type { MessageAttachment } from "./useChatStore";
import { imageAttachments } from "./useChatStore";
import AttachmentChip from "./AttachmentChip";
import ChangedFilesTurnCard from "./changedFiles/ChangedFilesTurnCard";
import { useChangedFilesVisible } from "./changedFiles/changedFilesVisibility";
import type { ChangedFilesSummary, CommitChangedFiles, ConversationChangedFilesSummary } from "./changedFiles/types";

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

/** One assistant text bubble (the shell shared by every segment).
 *
 *  `thought` is the reasoning that PRECEDED this bubble's text, nested into the
 *  bubble itself (below the text) rather than floating as a separate row — so a
 *  thought is anchored to the bubble it produced and never drifts around the
 *  turn. It sits after the text because the settled lane mounts at turn end;
 *  above the text it would push the answer down and fight the scroll lock. */
function Bubble({
  palette,
  author,
  isSelf,
  showHeader,
  thought,
  wide,
  bubblePadding,
  trailer,
  children,
}: {
  palette: BotColorPalette | null;
  author: MessageAuthor;
  isSelf: boolean;
  showHeader: boolean;
  thought?: React.ReactNode;
  wide?: boolean;
  bubblePadding: string;
  /** Row directly under the bubble, exactly as wide as it (reply audio, TASK-2618). */
  trailer?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`relative ${isSelf ? "self-end" : "self-start"} ${showHeader ? "pt-9 sm:pt-4" : ""} ${wide ? "w-full" : "inline-block max-w-full"}`}
    >
      {showHeader && (
        <MessageAuthorHeader
          author={author}
          palette={palette}
          showMobileAvatar={!!palette}
          mobileAvatarSize="lg"
          className="floating-glass-surface chat-author-tab absolute -left-2 -top-1 z-20 justify-start rounded-full border px-2 py-0.5 uppercase"
        />
      )}
      <div
        data-assistant-bubble
        // With a trailer the bubble fills the wrapper, so bubble and trailer share one width.
        className={`relative ${wide || trailer ? "w-full" : "inline-block max-w-full"} overflow-hidden ${bubblePadding} text-left ${palette ? `ring-1 ring-inset ring-slate-950/45 ${getBubbleShapeClass(isSelf)}` : ""}`}
        style={palette ? bubbleStyle(palette, false) : undefined}
      >
        <div className="relative z-10 min-w-0">
          {children}
          {thought && <div className={children ? "mt-2" : undefined}>{thought}</div>}
        </div>
      </div>
      {trailer}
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
  /** Rendered directly under the last text bubble at its width (reply audio).
   *  Falls back to the footer row when the turn has no text bubble. */
  bubbleFooter?: React.ReactNode;
  /** Server-known image attachments the bot produced this turn (e.g. Playwright
   *  screenshots persisted to the media store). Committed/reload path only —
   *  the streaming caller leaves this undefined. */
  attachments?: MessageAttachment[];
  /** Opens the shared lightbox for an attachment grid. */
  onOpenLightbox?: (attachments: MessageAttachment[], index: number) => void;
  /** TASK-661: files this turn changed. Rendered as a compact link row that
   *  opens the shared diff modal. Committed/reload path (and live turn_complete);
   *  the streaming caller leaves this undefined until the turn ends. */
  changedFiles?: ChangedFilesSummary;
  /** Full conversation scope used by Commit all. */
  conversationChangedFiles?: ConversationChangedFilesSummary | null;
  /** Visible aggregate from turns other than this one. */
  otherConversationChangedFiles?: ConversationChangedFilesSummary | null;
  conversationChangedFilesLoading?: boolean;
  conversationChangedFilesSessionId?: string | null;
  /** Sends a generated prompt, then advances the durable commit boundary. */
  onCommitChangedFiles?: CommitChangedFiles;
  /** Mid-turn user steering bubbles anchored to assistant-content offsets. */
  interrupts?: TurnInterrupt[];
  /** Renders one anchored interrupt with the transcript's canonical user bubble. */
  renderInterrupt?: (interrupt: TurnInterrupt) => React.ReactNode;
}

/**
 * One row of the turn, bound to the avatar gutter. THE single place that decides
 * how any item (thought cloud, text bubble, tool run, attachments, footer) binds
 * to the bot avatar: the avatar is drawn once, on the first row; every following
 * row gets an equal-width spacer so the whole turn stays left-aligned to one
 * gutter. This is why subsequent thought clouds read as emanating from the same
 * avatar instead of floating detached (continuation-gutter pattern).
 *
 * Desktop only — on mobile the gutter is hidden and the avatar lives inside the
 * bubble header (see Bubble), so rows are full-width and not indented.
 */
function GutterRow({
  showAvatar,
  author,
  isSelf,
  palette,
  children,
}: {
  showAvatar: boolean;
  author: MessageAuthor;
  isSelf: boolean;
  palette: BotColorPalette | null;
  children: React.ReactNode;
}) {
  const opsApprover = useIsOpsApprover(author.entityType === "bot" ? author.entityId : null);
  return (
    <div className={`flex items-start gap-3 ${isSelf ? "flex-row-reverse" : "flex-row"}`}>
      <div className="hidden sm:block w-9 sm:w-10 shrink-0">
        {showAvatar && palette && (
          <BotAvatar
            size="lg"
            avatar={author.avatar}
            avatarRender={author.avatarRender}
            entityType={author.entityType ?? "unknown"}
            palette={palette}
            opsApprover={opsApprover}
          />
        )}
      </div>
      <div className={`min-w-0 flex-1 ${isSelf ? "text-right" : "text-left"}`}>{children}</div>
    </div>
  );
}

function AssistantTurnImpl({
  scrollKey,
  scrollAlias,
  content,
  reasoning,
  reasoningSegments,
  calls,
  streaming,
  showTyping = true,
  botId,
  author,
  isSelf = false,
  palette,
  footer,
  replyFold,
  bubbleFooter,
  attachments,
  onOpenLightbox,
  changedFiles,
  conversationChangedFiles,
  otherConversationChangedFiles,
  conversationChangedFilesLoading = false,
  conversationChangedFilesSessionId = null,
  onCommitChangedFiles,
  interrupts = [],
  renderInterrupt,
}: AssistantTurnProps) {
  const bubbleSize = useChatBubbleSizeClasses();
  // One shared turn model powers full chat and compact timeline cards. This is
  // the only normalization point for text/tool ordering and sub-agent nesting.
  const { items: renderItems, childrenByParent, responseScope } =
    buildTurnModel({ content, calls, streaming, botId, interrupts });

  // Global tool-card density (composer popup → "Tool cards: Min / Med / Full").
  // The interleaved cards lost their per-group segmented control, so this single
  // preference is the one place that drives minimized / preview / full. Each
  // card can still be toggled individually (it escapes the group locally).
  const [toolDensity] = usePreference<ToolCardDensity>(
    TOOL_CARD_DENSITY_KEY,
    DEFAULT_TOOL_CARD_DENSITY,
  );
  const [changedFilesVisible] = useChangedFilesVisible();

  const bracketStroke = palette?.accentColor
    ? `linear-gradient(180deg, rgba(255,255,255,0.02) 0%, color-mix(in srgb, ${palette.accentColor} 12%, rgba(255,255,255,0.08)) 48%, rgba(255,255,255,0.02) 100%)`
    : "linear-gradient(180deg, rgba(255,255,255,0.02) 0%, rgba(255,255,255,0.07) 48%, rgba(255,255,255,0.02) 100%)";

  // Live reasoning renders once in the pane-level floating overlay. The durable
  // inline lane appears only after the turn settles, avoiding two aggregating
  // thought UIs during the same stream.
  const topLevelToolCount = calls.filter((call) =>
    !call.parentToolUseId && !isAskUserQuestionCall(call)).length;
  // Legacy asks without an SDK id may match their record by turn only when the
  // turn holds a single ask (see questionForCall).
  const askCount = calls.filter(isAskUserQuestionCall).length;
  // One summary per turn; multiple inline thought regions must not each repeat
  // the same turn-level tool count.
  const thoughtToolCount = reasoningSegments && reasoningSegments.length > 1 ? 0 : topLevelToolCount;
  const thoughtLane = (key: string, t: { text: string; streaming: boolean }): React.ReactNode =>
    !shouldRenderInlineReasoning(streaming) ? null : (
      <ReasoningLane key={key} reasoning={t.text} hasContent streaming={false} toolCount={thoughtToolCount} />
    );

  // Consecutive same-name tool calls pair into a compact 2-column grid
  // (grouping + skip rules live in ./toolGrouping, shared with AgentActivityRow
  // and the subagent body via <GroupedToolCards>).

  // Render one interleave item. Text bubbles ALWAYS carry the name header now and
  // host their preceding reasoning as a nested `thought` (TASK-301 nest). Tool
  // runs are sub-indents — no header, no avatar (the gutter spacer aligns them).
  // `isLast` drives the streaming blink cursor on the final bubble.
  let lastTextIndex = -1;
  for (let i = renderItems.length - 1; i >= 0; i--) {
    if (renderItems[i].kind === "text") { lastTextIndex = i; break; }
  }
  const blankLiveTurn = streaming && calls.length === 0 &&
    renderItems.every((item) => item.kind === "text" && !item.text.trim());
  // A turn with no rendered text bubble keeps the bubble footer in its footer row.
  const placedBubbleFooter = lastTextIndex !== -1 && !blankLiveTurn;
  const fold = replyFold && placedBubbleFooter && content.trim() ? replyFold : null;
  const renderItem = (item: TurnRenderItem, i: number, thought?: React.ReactNode): React.ReactNode => {
    const isLast = i === renderItems.length - 1;
    if (item.kind === "text") {
      const text = emojiizeText(sanitizeMessageContent(item.text));
      const wide = hasPotentiallyWideMarkdown(text);
      return (
        <Bubble key={`seg-${item.start}`} palette={palette} author={author} isSelf={isSelf} showHeader thought={thought} wide={wide} bubblePadding={bubbleSize.bubblePadding}
          trailer={i === lastTextIndex ? bubbleFooter : undefined}>
          {fold?.collapsed ? i === lastTextIndex && (
            <div className={bubbleSize.assistantBody} data-scroll-anchor={scrollKey && `${scrollKey}:reply-preview`} data-scroll-anchor-alias={scrollAlias && `${scrollAlias}:reply-preview`}>
              <ReplyFoldPreview text={emojiizeText(sanitizeMessageContent(content))} expand={fold.toggle} />
            </div>
          ) : <SegmentBody text={text} sizeClass={bubbleSize.assistantBody} scrollKey={scrollKey ? `${scrollKey}:text:${item.start}` : undefined} scrollAlias={scrollAlias ? `${scrollAlias}:text:${item.start}` : undefined} streaming={Boolean(streaming && isLast)} />}
          {!fold?.collapsed && streaming && isLast && (
            <span className="inline-block w-2 h-4 ml-1 animate-blink" style={typingStyle(palette, false)} />
          )}
        </Bubble>
      );
    }
    if (item.kind === "interrupt") {
      return renderInterrupt?.(item.interrupt) ?? null;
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
          {toolDensity !== "minimal" && <ResponseBoundary
            call={item.call}
            scope={responseScope}
            frame={(line) => (
              <GutterRow showAvatar={false} author={author} isSelf={isSelf} palette={palette}>
                {line}
              </GutterRow>
            )}
          />}
          <QuestionRecord
            askCall={item.call}
            callStats={toolDensity === "minimal" ? <ResponseBoundary call={item.call} scope={responseScope} compact /> : undefined}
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
      <div key={`run-${item.calls[0]?.key ?? i}`} className={isAgentRun ? "relative" : "relative pl-3 sm:pl-4"}>
        {!isAgentRun && (
          <span aria-hidden className="pointer-events-none absolute left-0 top-2 bottom-2 w-px rounded-full" style={{ background: bracketStroke }} />
        )}
        <GroupedToolCards
          items={item.calls}
          getName={(rc) => rc.call.name}
          getKey={(rc) => rc.key}
          getCall={(rc) => rc.call}
          responseScope={responseScope}
          compactCallStats={toolDensity === "minimal"}
          renderCard={({ call }, callStats) => (
            <ClaudeToolCallCard
              call={call}
              callStats={callStats}
              defaultExpanded={toolDensity === "expanded"}
              groupViewLevel={toolDensity}
            />
          )}
        />
      </div>
    );
  };

  // The in-flight / placeholder bubble — hosts the live thought before any answer
  // text exists, plus typing dots while streaming (an ellipsis on the rare
  // committed-but-empty turn).
  const shellBubble = (key: string, thought?: React.ReactNode): React.ReactNode => (
    <Bubble key={key} palette={palette} author={author} isSelf={isSelf} showHeader thought={thought} bubblePadding={bubbleSize.bubblePadding}>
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

  // The turn's body as gutter-tagged rows. `avatar` marks bot utterances (text
  // bubbles) that carry the avatar; tool runs are sub-indents (avatar:false →
  // spacer). Reasoning NESTS into the bubble it preceded: each run is assigned to
  // the first text bubble whose text starts at/after the run's content offset, so
  // the thought rides inside that bubble's header instead of floating as its own
  // row. Runs with no upcoming bubble (live thinking before the answer streams)
  // collect into a trailing in-flight shell. Committed/reload path (no offset
  // segments) nests the whole reasoning blob into the first bubble.
  type ColumnRow = { key: string; avatar: boolean; standalone?: boolean; node: React.ReactNode };
  type Thought = { text: string; streaming: boolean };
  const buildColumn = (): ColumnRow[] => {
    const segs =
      reasoningSegments && reasoningSegments.length > 0
        ? [...reasoningSegments].sort((a, b) => a.offset - b.offset)
        : null;
    const rows: ColumnRow[] = [];
    const push = (node: React.ReactNode, avatar: boolean, standalone = false) =>
      rows.push({
        key: React.isValidElement(node) && node.key != null ? String(node.key) : `row-${rows.length}`,
        avatar,
        standalone,
        node,
      });

    // Assign each reasoning run to the bubble it precedes (or to `trailing`).
    const merge = (cur: Thought | undefined, text: string, live: boolean): Thought => ({
      text: cur ? `${cur.text}\n\n${text}` : text,
      streaming: (cur?.streaming ?? false) || live,
    });
    const thoughtByItem = new Map<number, Thought>();
    let trailing: Thought | null = null;
    if (segs) {
      // Keep segment assignment stable through the live → committed handoff. The
      // live lanes themselves are suppressed above; the floating overlay owns them.
      const liveIdx = streaming ? segs.length - 1 : -1;
      segs.forEach((seg, si) => {
        const target = renderItems.findIndex((it) => it.kind === "text" && it.start >= seg.offset);
        const live = si === liveIdx;
        if (target === -1) trailing = merge(trailing ?? undefined, seg.text, live);
        else thoughtByItem.set(target, merge(thoughtByItem.get(target), seg.text, live));
      });
    } else if (reasoning && reasoning.trim().length > 0) {
      const firstText = renderItems.findIndex((it) => it.kind === "text");
      const t: Thought = { text: reasoning, streaming };
      if (firstText === -1) trailing = t;
      else thoughtByItem.set(firstText, t);
    }

    // Fold trailing reasoning into the LAST text bubble once content exists so
    // its durable destination is stable at commit. During streaming the inline
    // lane is suppressed and only the pane-level overlay is visible.
    if (trailing && renderItems.length > 0) {
      let lastText = -1;
      for (let i = renderItems.length - 1; i >= 0; i--) {
        if (renderItems[i].kind === "text") { lastText = i; break; }
      }
      if (lastText !== -1) {
        thoughtByItem.set(
          lastText,
          merge(thoughtByItem.get(lastText), trailing.text, trailing.streaming),
        );
        trailing = null;
      }
    }

    if (renderItems.length === 0 || blankLiveTurn) {
      // Whitespace/phase/reasoning are not answer text. Keep the original dots
      // in the first text slot, including until throttled markdown is visible.
      // Matching its key avoids remounting the bubble on the first real token.
      if (streaming && showTyping) {
        push(shellBubble("seg-0", trailing ? thoughtLane("think-live", trailing) : undefined), true);
      } else if (!streaming && trailing) {
        // Committed turn with only reasoning, no content — render a thought-only
        // bubble. No "..." placeholder (shellBubble shows that on committed turns
        // which misleads the user into thinking content is pending).
        push(
          <Bubble key="thought-only" palette={palette} author={author} isSelf={isSelf} showHeader thought={thoughtLane("think-settled", trailing)} bubblePadding={bubbleSize.bubblePadding}>
            {null}
          </Bubble>,
          true,
        );
      }
      return rows;
    }

    renderItems.forEach((item, i) => {
      if (item.kind === "text") {
        const t = thoughtByItem.get(i);
        if (fold?.collapsed && i !== lastTextIndex && (!t || streaming)) return;
        push(renderItem(item, i, t ? thoughtLane(`think-${item.start}`, t) : undefined), true);
      } else {
        push(renderItem(item, i), false, item.kind !== "toolrun");
      }
    });
    // ONE trailing shell (see needsTrailingShell). A stable key keeps it mounted
    // as reasoning starts after a steer, instead of remounting it.
    if ((!streaming || showTyping) && needsTrailingShell({ streaming, items: renderItems, hasTrailingThought: trailing !== null })) {
      push(shellBubble("trailing-shell", trailing ? thoughtLane("think-live", trailing) : undefined), true);
    }
    return rows;
  };

  // Each row binds to the avatar gutter via GutterRow: thought clouds and text
  // bubbles carry the avatar; tool runs (sub-indents) get an equal-width spacer
  // so they stay aligned without a redundant avatar.
  const columnRows = buildColumn();

  return (
    <ChildToolCallsContext.Provider value={childrenByParent}>
    <AgentReportOwnsResponseContext.Provider value={!!botId}>
    <div className={`group flex ${isSelf ? "justify-end" : "justify-start"}`}>
      <div className="w-full max-w-[96%] flex flex-col gap-2">
        {columnRows.map((row) => row.standalone ? (
          <React.Fragment key={row.key}>{row.node}</React.Fragment>
        ) : (
          <GutterRow key={row.key} showAvatar={row.avatar} author={author} isSelf={isSelf} palette={palette}>
            {row.node}
          </GutterRow>
        ))}
        {changedFilesVisible && changedFiles && changedFiles.files.length > 0 && (
          <GutterRow showAvatar={false} author={author} isSelf={isSelf} palette={palette}>
            <ChangedFilesTurnCard
              summary={changedFiles}
              aggregate={conversationChangedFiles}
              otherTurns={otherConversationChangedFiles}
              loadingAggregate={conversationChangedFilesLoading}
              sessionId={conversationChangedFilesSessionId}
              onCommit={onCommitChangedFiles}
            />
          </GutterRow>
        )}
        {attachments && attachments.length > 0 && (
          <GutterRow showAvatar={columnRows.length === 0} author={author} isSelf={isSelf} palette={palette}>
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
        {(footer || (bubbleFooter && !placedBubbleFooter)) && (
          <GutterRow showAvatar={false} author={author} isSelf={isSelf} palette={palette}>
            {/* Same full content column as the tool cards; stats stay inside it. */}
            <div className="w-full min-w-0">
              {!placedBubbleFooter && bubbleFooter}
              <ReplyFoldContext.Provider value={fold && {
                ...fold,
                scrollKey: scrollKey && `${scrollKey}:reply-fold`,
                scrollAlias: scrollAlias && `${scrollAlias}:reply-fold`,
              }}>
                {footer}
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
