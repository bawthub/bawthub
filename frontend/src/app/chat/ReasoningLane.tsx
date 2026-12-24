"use client";

import React from "react";
import { ChevronRight, Lightbulb, ListCollapse } from "lucide-react";
import { ReasoningBody } from "./reasoning/ReasoningBody";
import { ReasoningPane } from "./reasoning/ReasoningPane";
import {
  nextReasoningSize,
  REASONING_SIZE_LABELS,
  REASONING_SIZE_MAX_HEIGHT,
  setReasoningSize,
  useReasoningSize,
} from "./reasoning/reasoningSize";
import { REASONING_IDLE_MS } from "./reasoning/activeReasoning";
import { useReasoningTailFollow } from "./reasoning/useReasoningTailFollow";
import { REASONING_BODY_BASE_CLASS } from "./reasoning/reasoningBodyStyle";
import { compactReasoningPreview } from "./reasoning/reasoningPreview";
import { BotAvatar } from "./BotAvatar";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import type { BotColorPalette } from "@/lib/botColorUtils";
import type { TurnActivity } from "./reasoning/turnActivity";
import { turnActivityStatus } from "./reasoning/turnActivityStatus";
import { CloudStatusLabel, useCloudTurnStatus } from "./status/CloudTurnStatus";
import type { LiveUpstreamStatus } from "./status/liveUpstreamStatus";
import { thoughtsShownByDefault, useReasoningKeepOpen, useReasoningWindowMode } from "./reasoning/reasoningWindowMode";

interface ReasoningSurfaceProps {
  reasoning: string;
  /** Optional display-only bursts for the live floater. Durable inline reasoning
   * remains one canonical string; earlier bursts are only visually separated. */
  reasoningBursts?: string[];
  activity?: TurnActivity;
  phase?: LiveUpstreamStatus | null;
  turnActions?: React.ReactNode;
  live: boolean;
  followTail?: boolean;
  open: boolean;
  onToggleOpen?: () => void;
  onTogglePlacement?: () => void;
  onCycleSize?: () => void;
  className?: string;
  surfaceClassName?: string;
  bodyMaxHeight?: number | string;
  variant?: "inline" | "floating";
  floatingTitle?: string;
  floatingBotAvatar?: string | null;
  floatingBotAvatarRender?: string | null;
  floatingBotPalette?: BotColorPalette | null;
  floatingHeaderDragging?: boolean;
  onFloatingHeaderPointerDown?: React.PointerEventHandler<HTMLDivElement>;
  onFloatingHeaderPointerMove?: React.PointerEventHandler<HTMLDivElement>;
  onFloatingHeaderPointerUp?: React.PointerEventHandler<HTMLDivElement>;
  onFloatingHeaderDoubleClick?: React.MouseEventHandler<HTMLDivElement>;
  onFloatingHeaderKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
}

/** Shared reasoning presentation for the durable inline lane and live mirror. */
export function ReasoningSurface({
  reasoning,
  reasoningBursts,
  activity,
  phase = null,
  turnActions,
  live,
  followTail = live,
  open,
  onToggleOpen,
  onTogglePlacement,
  onCycleSize,
  className = "",
  surfaceClassName = "bg-black/25",
  bodyMaxHeight,
  variant = "inline",
  floatingTitle,
  floatingBotAvatar,
  floatingBotAvatarRender,
  floatingBotPalette = null,
  floatingHeaderDragging = false,
  onFloatingHeaderPointerDown,
  onFloatingHeaderPointerMove,
  onFloatingHeaderPointerUp,
  onFloatingHeaderDoubleClick,
  onFloatingHeaderKeyDown,
}: ReasoningSurfaceProps) {
  const sizeLevel = useReasoningSize();
  const bubbleSize = useChatBubbleSizeClasses();
  const reasoningBodyClass = `${REASONING_BODY_BASE_CLASS} ${bubbleSize.reasoningBody}`;
  const activityStatus = activity ? turnActivityStatus(activity, live) : null;
  const cloudStatus = useCloudTurnStatus(activity ?? { parts: [], calls: [], ordered: false }, live, phase);
  const {
    scrollRef: bodyRef,
    contentRef,
    onScroll,
  } = useReasoningTailFollow(open && followTail, reasoning);
  const preview = compactReasoningPreview(reasoning);

  const onBodyKeyDown = React.useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onCycleSize?.();
    },
    [onCycleSize],
  );

  return (
    <div className={`self-start w-full min-w-0 ${className}`}>
      {variant === "floating" ? (
        <>
        <div className="flex min-h-7 items-center gap-1">
          <div
            role="button"
            tabIndex={0}
            aria-label="Drag thinking window. Use arrow keys to move; press Home to reset."
            title="Drag to move · Double-click to reset"
            onPointerDown={onFloatingHeaderPointerDown}
            onPointerMove={onFloatingHeaderPointerMove}
            onPointerUp={onFloatingHeaderPointerUp}
            onPointerCancel={onFloatingHeaderPointerUp}
            onDoubleClick={onFloatingHeaderDoubleClick}
            onKeyDown={onFloatingHeaderKeyDown}
            className={`flex min-h-7 min-w-0 flex-1 touch-none select-none items-center gap-1.5 rounded-md px-1 ${bubbleSize.reasoningHeader} text-white/90 transition-colors hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70 motion-reduce:transition-none ${floatingHeaderDragging ? "cursor-grabbing bg-white/[0.05]" : "cursor-grab"}`}
          >
            <BotAvatar
              avatar={floatingBotAvatar}
              avatarRender={floatingBotAvatarRender}
              palette={floatingBotPalette}
              size="sm"
              variant="rail"
            />
            <span className="truncate">{floatingTitle ?? "Thought process"}</span>
            {activityStatus && <span className="min-w-0 truncate">· <CloudStatusLabel {...cloudStatus} /></span>}
          </div>
          {turnActions}
          <button
            type="button"
            onClick={onToggleOpen}
            aria-label={open ? "Collapse thinking" : "Expand thinking"}
            aria-expanded={open}
            className="touch-hit flex h-7 w-8 shrink-0 items-center justify-center rounded-md text-white/75 transition-colors hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70"
          >
            <span aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}>⌄</span>
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onTogglePlacement?.();
            }}
            aria-label="Show thinking in the reply"
            title="Show in the reply"
            className="touch-hit flex h-7 w-8 shrink-0 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-white/[0.08] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70 motion-reduce:transition-none"
          >
            <ListCollapse className="h-3.5 w-3.5" />
          </button>
        </div>
        {!open && preview && (
          <div className="line-clamp-2 whitespace-pre-line break-words px-2 pb-1 text-body text-white/90" aria-live="polite">
            {preview}
          </div>
        )}
        </>
      ) : (
        // TASK-3062: a plain row in the turn's work list — "Thought" and the
        // first line as a preview, tap to expand in place.
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={open}
          data-thought-row
          className="flex w-full min-w-0 items-center gap-2 whitespace-nowrap rounded-lg border border-white/10 bg-black/20 px-2.5 py-1 text-left text-label leading-[22px] text-white/80 transition-colors hover:border-white/20 hover:text-white/95 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/20 motion-reduce:transition-none"
        >
          <Lightbulb className="h-[13px] w-[13px] shrink-0 text-amber-200/70" aria-hidden="true" />
          <span className="shrink-0 font-medium">{live ? "Thinking…" : "Thought"}</span>
          {!open && !live && preview && (
            <span className="min-w-0 flex-1 truncate text-caption text-white/55">{preview}</span>
          )}
          {open && !live && (
            <span className="min-w-0 flex-1 text-caption text-white/25">
              {REASONING_SIZE_LABELS[sizeLevel]}
            </span>
          )}
          {!live && (
            <ChevronRight aria-hidden="true" className={`ml-auto h-3 w-3 shrink-0 text-white/45 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
          )}
          {live && (
            <span className="ml-1 flex gap-0.5" aria-label="Reasoning is streaming">
              <span className="h-1 w-1 animate-bounce rounded-full bg-white/40 motion-reduce:animate-none" />
              <span className="h-1 w-1 animate-bounce rounded-full bg-white/40 [animation-delay:150ms] motion-reduce:animate-none" />
              <span className="h-1 w-1 animate-bounce rounded-full bg-white/40 [animation-delay:300ms] motion-reduce:animate-none" />
            </span>
          )}
        </button>
      )}
      {open && (variant !== "floating" || reasoning.trim()) && (
        <div
          ref={bodyRef}
          onScroll={onScroll}
          onClick={variant === "inline" ? onCycleSize : undefined}
          onKeyDown={variant === "inline" ? onBodyKeyDown : undefined}
          role={variant === "inline" ? "button" : undefined}
          tabIndex={variant === "inline" ? 0 : undefined}
          title={variant === "inline" ? `Thinking size: ${REASONING_SIZE_LABELS[sizeLevel]}` : undefined}
          aria-label={variant === "inline" ? `Reasoning. Current size ${REASONING_SIZE_LABELS[sizeLevel]}. Activate to change size.` : "Live reasoning"}
          style={{ maxHeight: bodyMaxHeight ?? REASONING_SIZE_MAX_HEIGHT[sizeLevel] }}
          className={
            variant === "floating"
              ? `mt-1 min-h-0 select-text overflow-y-auto rounded-lg border border-white/10 px-3 py-2 shadow-inner shadow-black/10 scrollbar-hide focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70 ${surfaceClassName}`
              : `mt-1 cursor-pointer overflow-y-auto rounded-lg border border-white/10 px-3 py-2 scrollbar-hide transition-[max-height] duration-200 focus:outline-none focus:ring-1 focus:ring-white/20 motion-reduce:transition-none ${surfaceClassName}`
          }
        >
          <div ref={contentRef}>
            <ReasoningBody
              reasoning={reasoning}
              reasoningBursts={reasoningBursts}
              streaming={live || followTail}
              className={reasoningBodyClass}
            />
          </div>
        </div>
      )}
    </div>
  );
}


/** Durable inline lane with activity-driven disclosure (TASK-301). */
export function ReasoningLane({
  reasoning,
  hasContent,
  streaming,
  pane,
  botId,
  turnKey,
  index,
}: {
  reasoning: string;
  hasContent: boolean;
  streaming: boolean;
  /** TASK-3102: show this run as the reading pane. `turnStreaming` keeps it
   *  open at one height until the turn ends; `runStreaming` follows its tail. */
  pane?: { turnStreaming: boolean; runStreaming: boolean };
  botId?: string | null;
  turnKey?: string;
  index?: number;
}) {
  const [mode] = useReasoningWindowMode();
  const [keepOpen] = useReasoningKeepOpen();
  // Reasoning with no words (empty, or only a stray list marker like "1.")
  // renders nothing rather than an empty box.
  if (!/[\p{L}]/u.test(reasoning)) return null;
  if (pane) {
    // TASK-3150: the quick menu's lightbulb keeps every turn's thoughts open.
    const shown = keepOpen || thoughtsShownByDefault(mode);
    const live = pane.runStreaming;
    // Pop shows the thought being written in its window (or drawer); Hide shows none.
    if (live && (mode === "popout" || mode === "hidden")) return null;
    // Auto and Min tuck a thought away once it has been read; Auto leaves a line to reopen it.
    const tuckAway = !shown && (mode === "auto" || mode === "min");
    if (!live && !shown && !tuckAway) return null;
    return <ReasoningPane reasoning={reasoning} botId={botId} turnKey={turnKey} index={index} {...pane} minimized={mode === "min"} tuckAway={tuckAway} marker={mode === "auto"} keepOpen={keepOpen} />;
  }
  return <ReasoningLaneRow reasoning={reasoning} hasContent={hasContent} streaming={streaming} />;
}

function ReasoningLaneRow({
  reasoning,
  hasContent,
  streaming,
}: {
  reasoning: string;
  hasContent: boolean;
  streaming: boolean;
}) {
  const [manualOpen, setManualOpen] = React.useState<boolean | null>(null);
  const [collapsedReasoning, setCollapsedReasoning] = React.useState<string | null>(null);
  const sizeLevel = useReasoningSize();
  const autoOpen = streaming && (!hasContent || collapsedReasoning !== reasoning);
  const open = manualOpen ?? autoOpen;

  React.useEffect(() => {
    if (manualOpen !== null || !streaming || !hasContent) return;
    const timer = setTimeout(() => setCollapsedReasoning(reasoning), REASONING_IDLE_MS);
    return () => clearTimeout(timer);
  }, [reasoning, streaming, manualOpen, hasContent]);

  const toggleOpen = React.useCallback(() => {
    setManualOpen(!open);
  }, [open]);
  const cycleSize = React.useCallback(() => {
    setReasoningSize(nextReasoningSize(sizeLevel));
  }, [sizeLevel]);

  return (
    <ReasoningSurface
      reasoning={reasoning}
      live={streaming && !hasContent}
      followTail={streaming}
      open={open}
      onToggleOpen={toggleOpen}
      onCycleSize={cycleSize}
    />
  );
}
