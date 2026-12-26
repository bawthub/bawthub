"use client";

import { forwardRef } from "react";
import clsx from "clsx";
import { BotPickerAvatar } from "@/lib/bots/BotAvatar";
import {
  profileHighlightStripStyle,
  type BotColorPalette,
} from "@/lib/botColorUtils";

/**
 * Optional live-activity overlay for a bot tile. Omit it entirely for a plain
 * tile (e.g. the /tools/bots roster). When present it draws a status dot for
 * "working right now" — the same in-turn signal the bot rail shows.
 */
export interface BotTileStatus {
  /** A turn is actively running for this bot right now (real-time SSE). */
  busy: boolean;
}

export interface BotTileProps {
  avatar?: string | null;
  /** Self-hosted data: URL render of ``avatar`` — keeps avatars off any CDN. */
  avatarRender?: string | null;
  name: string;
  palette: BotColorPalette;
  isSelected: boolean;
  onSelect: () => void;
  tabIndex?: number;
  disabled?: boolean;
  status?: BotTileStatus;
  /** Set when the tile owns a context menu: announces it on the focusable button. */
  menuExpanded?: boolean;
}

/**
 * Vertical section title used to separate bot groups (CHAT / AGENTS) in a
 * horizontal roster. Reads bottom-to-top along the left edge of its group.
 */
export function BotGroupLabel({ label }: { label: string }) {
  return (
    <span
      aria-hidden
      className="flex shrink-0 select-none items-center self-stretch rotate-180 pr-0.5 text-caption font-semibold uppercase tracking-[0.2em] text-white/30 [writing-mode:vertical-rl]"
    >
      {label}
    </span>
  );
}

/**
 * The single bot tile used across the app — the /tools/bots roster and the
 * task Assign-Bot picker share this one component so the look never drifts.
 * The only per-context variation is the optional `status` overlay.
 */
export const BotTile = forwardRef<HTMLButtonElement, BotTileProps>(function BotTile(
  { avatar, avatarRender, name, palette, isSelected, onSelect, tabIndex = -1, disabled = false, status, menuExpanded },
  ref,
) {
  const isBusy = status?.busy ?? false;

  return (
    <button
      ref={ref}
      type="button"
      onClick={onSelect}
      disabled={disabled}
      tabIndex={tabIndex}
      aria-pressed={isSelected}
      aria-haspopup={menuExpanded === undefined ? undefined : "menu"}
      aria-expanded={menuExpanded}
      aria-label={`Select ${name}`}
      title={isBusy ? `${name} — working now` : name}
      className={clsx(
        // Fixed, avatar-sized footprint. `shrink-0` + `min-w-0` stop a long bot
        // name (a nowrap flex child) from forcing the tile wider than the avatar.
        "group relative flex w-20 shrink-0 min-w-0 flex-col items-center gap-2 rounded-[var(--radius-lg)] px-2 pt-2.5 pb-3",
        "border bg-[var(--surface-1)] transition-all duration-150",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
        "touch-target disabled:opacity-50 disabled:pointer-events-none",
        isSelected
          ? "border-transparent shadow-[0_8px_24px_-12px_rgba(0,0,0,0.6)]"
          : "border-[var(--border-subtle)] hover:border-[var(--border-emphasis)] hover:bg-[var(--surface-2)] active:scale-[0.98]",
      )}
      style={
        isSelected
          ? {
              boxShadow: `0 0 0 2px ${palette.accentColor}, 0 8px 24px -12px rgba(0,0,0,0.6)`,
              backgroundColor: `color-mix(in srgb, ${palette.bubbleBg} 35%, transparent)`,
            }
          : undefined
      }
    >
      <div className="flex h-14 w-14 items-center justify-center rounded-full">
        <BotPickerAvatar
          avatar={avatar}
          avatarRender={avatarRender}
          palette={palette}
          size="2xl"
          selected={isSelected}
          busy={isBusy}
        />
      </div>
      <span
        className={clsx(
          "block w-full min-w-0 truncate text-center text-caption font-medium leading-tight",
          isSelected ? "text-white" : "text-[var(--text-secondary)] group-hover:text-white",
        )}
      >
        {name}
      </span>
      {isSelected && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-2 bottom-0 h-[3px] rounded-full"
          style={profileHighlightStripStyle(palette)}
        />
      )}
    </button>
  );
});
