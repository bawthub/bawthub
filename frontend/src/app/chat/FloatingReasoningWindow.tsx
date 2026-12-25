"use client";

import React from "react";
import type { BotColorPalette } from "@/lib/botColorUtils";
import { usePreference } from "@/lib/preferences";
import { ReasoningSurface } from "./ReasoningLane";
import { CloudTurnActions } from "./status/CloudTurnStatus";
import type { LiveUpstreamStatus } from "./status/liveUpstreamStatus";
import type { TurnActivity } from "./reasoning/turnActivity";
import type { ResizeDirection, WindowGeometry } from "./reasoning/floatingReasoningDrag";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

const RESIZE_HANDLES: Array<{ direction: ResizeDirection; className: string }> = [
  { direction: "n", className: "-top-1 left-4 right-4 h-2 cursor-ns-resize" },
  { direction: "e", className: "-right-1 bottom-4 top-4 w-2 cursor-ew-resize" },
  { direction: "s", className: "-bottom-1 left-4 right-4 h-2 cursor-ns-resize" },
  { direction: "w", className: "-left-1 bottom-4 top-4 w-2 cursor-ew-resize" },
  { direction: "ne", className: "-right-1 -top-1 h-4 w-4 cursor-nesw-resize" },
  { direction: "se", className: "-bottom-1 -right-1 h-4 w-4 cursor-nwse-resize" },
  { direction: "sw", className: "-bottom-1 -left-1 h-4 w-4 cursor-nesw-resize" },
  { direction: "nw", className: "-left-1 -top-1 h-4 w-4 cursor-nwse-resize" },
];

type PointerHandler = React.PointerEventHandler<HTMLDivElement>;

interface FloatingReasoningWindowProps {
  surfaceRef: React.RefObject<HTMLDivElement | null>;
  palette: BotColorPalette;
  geometry: WindowGeometry;
  botAvatar?: string | null;
  botAvatarRender?: string | null;
  reasoning: string;
  activity: TurnActivity;
  phase: LiveUpstreamStatus | null;
  onStopTurn?: (turnId: string) => void | Promise<void>;
  onResumeTurn?: (turnId: string, userMessageId: string, instruction?: string) => void | Promise<void>;
  title: string;
  live: boolean;
  dragging: boolean;
  resizing: boolean;
  onDock: () => void;
  onReadingChange: (reading: boolean) => void;
  onHeaderPointerDown: PointerHandler;
  onHeaderPointerMove: PointerHandler;
  onHeaderPointerUp: PointerHandler;
  onHeaderDoubleClick: React.MouseEventHandler<HTMLDivElement>;
  onHeaderKeyDown: React.KeyboardEventHandler<HTMLDivElement>;
  onBeginResize: (direction: ResizeDirection) => PointerHandler;
  onResizeMove: PointerHandler;
  onResizeUp: PointerHandler;
  onResizeHandleKeyDown: React.KeyboardEventHandler<HTMLDivElement>;
}

type TintedWindowStyle = React.CSSProperties & {
  "--floating-reasoning-tint": string;
  "--floating-reasoning-accent": string;
};

/** Draggable desktop popout. By default reasoning reads inside the reply. */
export default function FloatingReasoningWindow({
  surfaceRef,
  palette,
  geometry,
  botAvatar,
  botAvatarRender,
  reasoning,
  activity,
  phase,
  onStopTurn,
  onResumeTurn,
  title,
  live,
  dragging,
  resizing,
  onDock,
  onReadingChange,
  onHeaderPointerDown,
  onHeaderPointerMove,
  onHeaderPointerUp,
  onHeaderDoubleClick,
  onHeaderKeyDown,
  onBeginResize,
  onResizeMove,
  onResizeUp,
  onResizeHandleKeyDown,
}: FloatingReasoningWindowProps) {
  const [open, setOpen] = usePreference<boolean>(ACCOUNT_PREF_KEYS.reasoningPopoutExpanded, true);
  const style: TintedWindowStyle = {
    "--floating-reasoning-tint": palette.hex,
    "--floating-reasoning-accent": palette.textColor,
    left: geometry.x,
    top: geometry.y,
    width: geometry.width,
    height: open && reasoning.trim() ? geometry.height : "auto",
  };

  React.useEffect(() => () => onReadingChange(false), [onReadingChange]);

  return (
    <div
      ref={surfaceRef}
      className={`group/reasoning pointer-events-auto fixed min-w-0 overflow-hidden rounded-xl border px-2 py-1 sm:px-3 sm:py-1.5 floating-glass-surface floating-reasoning-window ${resizing ? "select-none" : ""}`}
      onPointerEnter={() => onReadingChange(true)}
      onPointerLeave={() => onReadingChange(false)}
      onFocusCapture={() => onReadingChange(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onReadingChange(false);
      }}
      style={style}
    >
      <ReasoningSurface
        reasoning={reasoning}
        activity={activity}
        phase={phase}
        turnActions={<CloudTurnActions phase={phase} onStop={onStopTurn} onResume={onResumeTurn} layout="inline" />}
        live={live}
        open={open}
        onToggleOpen={() => setOpen(!open)}
        onTogglePlacement={onDock}
        bodyMaxHeight="none"
        className={open && reasoning.trim() ? "flex h-full flex-col" : "flex flex-col"}
        surfaceClassName="flex-1 bg-black/[0.04] pb-10"
        variant="floating"
        floatingTitle={title}
        floatingBotAvatar={botAvatar}
        floatingBotAvatarRender={botAvatarRender}
        floatingBotPalette={palette}
        floatingHeaderDragging={dragging}
        onFloatingHeaderPointerDown={onHeaderPointerDown}
        onFloatingHeaderPointerMove={onHeaderPointerMove}
        onFloatingHeaderPointerUp={onHeaderPointerUp}
        onFloatingHeaderDoubleClick={onHeaderDoubleClick}
        onFloatingHeaderKeyDown={onHeaderKeyDown}
      />
      {open && !!reasoning.trim() && RESIZE_HANDLES.map(({ direction, className }) => (
        <div
          key={direction}
          aria-hidden="true"
          className={`absolute z-20 touch-none [@media(pointer:coarse)]:hidden ${className}`}
          onPointerDown={onBeginResize(direction)}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeUp}
          onPointerCancel={onResizeUp}
        />
      ))}
      {open && !!reasoning.trim() && <svg
        aria-hidden="true"
        width="10"
        height="10"
        viewBox="0 0 10 10"
        className="pointer-events-none absolute bottom-1 right-1 text-white/0 transition-colors group-hover/reasoning:text-white/35 [@media(pointer:coarse)]:hidden"
      >
        <path d="M9 1 L1 9 M9 5 L5 9" stroke="currentColor" strokeWidth="1.2" fill="none" strokeLinecap="round" />
      </svg>}
      {open && !!reasoning.trim() && <div
        role="button"
        tabIndex={0}
        aria-label="Resize thinking window"
        title="Drag to resize"
        className="absolute -bottom-1 -right-1 z-30 hidden h-11 w-11 touch-none cursor-nwse-resize items-end justify-end rounded-tl-xl p-2 text-white/30 active:bg-white/[0.04] active:text-white/50 [@media(pointer:coarse)]:flex"
        onPointerDown={onBeginResize("se")}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeUp}
        onPointerCancel={onResizeUp}
        onKeyDown={onResizeHandleKeyDown}
      >
        <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10">
          <path d="M9 2 L2 9 M9 6 L6 9" stroke="currentColor" strokeWidth="1.25" fill="none" strokeLinecap="round" />
        </svg>
      </div>}
    </div>
  );
}
