"use client";

import React from "react";
import type { SortableTileState } from "./SortableActionTileGrid";

/**
 * The composer popup's action tile: styling constants, the custom icon set,
 * the per-tile config shape, and the tile button itself. Extracted from
 * StatusActionsPopover (TASK-540 made tiles data-driven; the drag-reorder work
 * moved the primitives here to keep the popover inside the chat module's
 * 500-line budget).
 */

// ── Tile styling: single source of truth for the icon-grid look (TASK-540). ──
// touch-manipulation: required for reliable hold-to-drag on real mobile —
// without it the browser's gesture heuristics can steal the touch for
// scrolling mid-drag (fires touchcancel, drag silently dies → "not swapping").
const tileBase =
  "chat-action-tile-glass flex flex-col items-center justify-center rounded-xl border text-center text-white/90 transition-[filter,box-shadow,border-color,background-color] duration-150 disabled:cursor-not-allowed disabled:opacity-40 select-none touch-manipulation";
const tileDensity = (compact: boolean) =>
  compact ? "min-h-11 gap-0.5 px-0.5 py-1" : "min-h-11 gap-0.5 p-1";
const tileIdle = "hover:brightness-125 active:brightness-90";
// ON state keeps the same glass shell as every action, then raises its edge,
// sheen, and depth so toggle state is visible without turning into a flat fill.
const tileOn = "chat-action-tile-glass-on hover:brightness-115 active:brightness-95";
// Plain (non-toggle) action tiles.
const tile = (compact: boolean) => `${tileBase} ${tileDensity(compact)} ${tileIdle}`;
// Toggle tile: glass ON treatment + hue-tinted label when active, idle
// otherwise. One place composes the on/off look for every toggle.
const toggleTile = (compact: boolean, on: boolean, onText = "") =>
  `${tileBase} ${tileDensity(compact)} ${on ? `${tileOn} ${onText}` : tileIdle}`;
const tileLabel = (compact: boolean) =>
  compact ? "text-caption font-medium leading-[1.05]" : "text-caption leading-[1.05]";
const iconCls = (compact: boolean) =>
  compact ? "h-[18px] w-[18px] flex-shrink-0" : "h-4 w-4 flex-shrink-0";
// Dragged-tile treatment (hold-to-drag reorder): ring + elevation so the
// picked-up tile reads as "lifted" above the grid (the slight scale comes
// from the dnd-kit transform, not a class — a class scale would be
// overridden by the inline transform).
// TASK-2597: the wide desktop menu lists actions as compact rows, not touch tiles.
const rowBase =
  "flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-caption text-white/85 transition-colors hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-40 select-none";
const rowOn = "bg-cyan-400/10 ring-1 ring-inset ring-cyan-300/25";
const tileDragging =
  "ring-2 ring-white/30 bg-white/[0.14] shadow-lg shadow-black/40 relative z-10 touch-none";

// Local icon components for the tiles that never had a lucide equivalent
// (History, Summaries, Agent prefix, TTS, Debug). Rendered as components so
// the config array can reference an icon uniformly — same shape as a lucide
// import. The SVG paths are copied verbatim from the pre-TASK-540 inline
// markup, so the glyphs are pixel-identical (a lucide swap would change them).
export type IconProps = { className?: string };
const svgProps = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  viewBox: "0 0 24 24",
} as const;
export function HistoryIcon({ className }: IconProps) {
  return (
    <svg className={className} {...svgProps}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
    </svg>
  );
}
export function SummariesIcon({ className }: IconProps) {
  return (
    <svg className={className} {...svgProps}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25H12" />
    </svg>
  );
}
export function AgentPrefixIcon({ className }: IconProps) {
  return (
    <svg className={className} {...svgProps}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 010 3.75H5.625a1.875 1.875 0 010-3.75z" />
    </svg>
  );
}
export function TtsIcon({ className }: IconProps) {
  return (
    <svg className={className} {...svgProps}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" />
    </svg>
  );
}
export function DebugIcon({ className }: IconProps) {
  return (
    <svg className={className} {...svgProps}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 12.75c1.148 0 2.278.08 3.383.237 1.037.146 1.866.966 1.866 2.013 0 3.728-2.35 6.75-5.25 6.75S6.75 18.728 6.75 15c0-1.046.83-1.867 1.866-2.013A24.204 24.204 0 0112 12.75zm0 0c2.883 0 5.647.508 8.207 1.44a23.91 23.91 0 01-1.152-6.135 3.36 3.36 0 00-.397-1.613 15.083 15.083 0 00-3.874-4.442M12 12.75c-2.883 0-5.647.508-8.207 1.44.406-2.108.766-4.162 1.152-6.135.068-.362.197-.703.397-1.013a15.1 15.1 0 013.874-4.442M12 12.75a2.25 2.25 0 002.248-2.354M12 12.75a2.25 2.25 0 01-2.248-2.354M15.784 2.6a6.712 6.712 0 01-7.568 0" />
    </svg>
  );
}

// One tile = one config object (see `actionTiles` in StatusActionsPopover).
// Order, visibility, and hue are fields, not JSX position. `order` sorts
// ascending (default 0) and is only the DEFAULT arrangement — the user's
// persisted drag order (useActionTileOrder) wins.
export interface ActionTileConfig {
  key: string;
  icon: React.ComponentType<IconProps>;
  iconColor: string;
  iconExtra?: string; // e.g. "animate-spin"
  label: string;
  /** Short tile label (TASK-2784); `label` still shows on desktop rows. */
  shortLabel?: string;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  toggle?: boolean; // true → toggleTile styling (glass ON chip)
  active?: boolean; // toggle on-state
  activeText?: string; // hue-tint for the label when active
  ariaPressed?: boolean;
  ariaHasPopup?: boolean;
  show?: boolean; // omit or true to render; false to hide
  order?: number; // ascending; default 0
}

export function ActionTile({
  icon: Icon,
  iconColor,
  iconExtra,
  label,
  shortLabel,
  title,
  onClick,
  disabled,
  toggle,
  active,
  activeText,
  ariaPressed,
  ariaHasPopup,
  setNodeRef,
  transformStyle,
  handleProps,
  isDragging,
  compact = false,
  row = false,
}: Omit<ActionTileConfig, "key" | "show" | "order"> & SortableTileState & {
  /** Touch layout uses larger targets, icons, and labels. */
  compact?: boolean;
  /** Desktop row: icon and label side by side. */
  row?: boolean;
}) {
  const shape = row
    ? `${rowBase}${toggle && active ? ` ${rowOn} ${activeText ?? ""}` : ""}`
    : toggle ? toggleTile(compact, !!active, activeText) : tile(compact);
  return (
    <button
      ref={setNodeRef}
      style={transformStyle}
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-pressed={ariaPressed}
      aria-haspopup={ariaHasPopup ? "dialog" : undefined}
      className={`${shape}${
        isDragging ? ` ${tileDragging}` : ""
      }`}
      {...handleProps}
    >
      <Icon className={`${row ? "h-4 w-4 flex-shrink-0" : iconCls(compact)} ${iconColor}${iconExtra ? ` ${iconExtra}` : ""}`} />
      <span className={row ? "min-w-0 truncate" : tileLabel(compact)}>{row ? label : shortLabel ?? label}</span>
    </button>
  );
}
