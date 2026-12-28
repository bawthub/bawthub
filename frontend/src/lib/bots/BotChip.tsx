"use client";

import type { ReactNode } from "react";
import { BotAvatar, type BotAvatarProps, type BotIdentitySize } from "./BotAvatar";
import { botChipStyle, type BotChipVariant, type BotColorPalette } from "@/lib/botColorUtils";

/**
 * BotChip — the shared "this bot" label: avatar + name as one indivisible unit
 * with a single, site-wide color treatment. Use this instead of hand-wiring a
 * `<BotAvatar>` next to accent-colored text; it guarantees the two never drift
 * apart and that every bot label on the site shares one look (tweakable in one
 * place via `botChipStyle`).
 *
 * Variants (see botChipStyle): `tint` (default outline+tint), `outline`,
 * `solid`, `plain` (text-only header label).
 */

type ChipSize = "xs" | "sm" | "md" | BotIdentitySize;

const CHIP: Record<
  ChipSize,
  { pad: string; text: string; gap: string; avatar: NonNullable<BotAvatarProps["size"]> }
> = {
  xs: { pad: "pl-0.5 pr-1.5 py-0.5", text: "text-caption", gap: "gap-1", avatar: "xs" },
  sm: { pad: "pl-1 pr-2 py-0.5", text: "text-caption", gap: "gap-1.5", avatar: "sm" },
  md: { pad: "pl-1 pr-2.5 py-1", text: "text-label", gap: "gap-2", avatar: "md" },
  inline: { pad: "pl-1 pr-2.5 py-1", text: "text-body", gap: "gap-2", avatar: "inline" },
  row: { pad: "pl-1 pr-3 py-1", text: "text-body", gap: "gap-2.5", avatar: "row" },
  card: { pad: "pl-1.5 pr-3 py-1.5", text: "text-reading", gap: "gap-3", avatar: "card" },
  hero: { pad: "pl-2 pr-4 py-2", text: "text-title", gap: "gap-3", avatar: "hero" },
};

export interface BotChipProps {
  name: string;
  palette: BotColorPalette | null;
  avatar?: string | null;
  avatarRender?: string | null;
  size?: ChipSize;
  variant?: BotChipVariant;
  /** Render the avatar inside the chip (default true). */
  showAvatar?: boolean;
  /** Avatar treatment (see BotAvatar `variant`). `rail` = the bot bar's dark
   *  bubble, for chips sitting on a coloured surface. */
  avatarVariant?: BotAvatarProps["variant"];
  /** Uppercase the name (default true — matches existing bot-name labels). */
  uppercase?: boolean;
  className?: string;
  title?: string;
  /** Keep a bounded chip on one line; its parent supplies the full label. */
  truncateName?: boolean;
  /** Overlay anchored to the avatar (status badge, ring). Rendered inside a
   *  relative wrapper so it positions against the avatar, not the chip. */
  avatarAdornment?: ReactNode;
  /** The bot holds approve_ops (TASK-1609): the avatar gets its gold mark. */
  opsApprover?: boolean;
  /** The bot is mid-turn: shows a pulsing "in turn" mark after the name.
   *  Pass `useStreamingBotIds().has(slug)`, the same source as the bot rail. */
  inTurn?: boolean;
}

/** The "in turn" mark. Its own element so a chip's uppercase never reaches it. */
function InTurnMark() {
  return (
    <span className="inline-flex items-center gap-1 text-caption font-medium normal-case tracking-normal text-emerald-300/90">
      <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
      in turn
    </span>
  );
}

export function BotChip({
  name,
  palette,
  avatar,
  avatarRender,
  size = "sm",
  variant = "tint",
  showAvatar = true,
  avatarVariant,
  uppercase = true,
  className = "",
  title,
  truncateName = false,
  avatarAdornment,
  inTurn = false,
  opsApprover = false,
}: BotChipProps) {
  const s = CHIP[size];
  const avatarBubble = showAvatar ? (
    <BotAvatar
      avatar={avatar}
      avatarRender={avatarRender}
      palette={palette}
      size={s.avatar}
      variant={avatarVariant}
      className="ring-1 ring-black/20"
      opsApprover={opsApprover}
    />
  ) : null;
  const avatarEl = avatarBubble && avatarAdornment
    ? <span className="relative shrink-0">{avatarBubble}{avatarAdornment}</span>
    : avatarBubble;
  // Only the label yields space; the avatar keeps its identity size.
  const label = truncateName ? <span className="truncate">{name}</span> : name;

  // `plain` = header-style text label: no surface, no padding.
  if (variant === "plain") {
    return (
      <span
        className={`inline-flex items-center ${s.gap} ${s.text} font-semibold tracking-wide ${
          uppercase ? "uppercase" : ""
        } ${truncateName ? "min-w-0 max-w-full" : ""} ${className}`}
        style={botChipStyle(palette, "plain")}
        title={title}
      >
        {avatarEl}
        {label}
        {inTurn && <InTurnMark />}
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center ${s.gap} rounded-md ${
        showAvatar ? s.pad : "px-2 py-0.5"
      } ${s.text} font-semibold tracking-wide ${uppercase ? "uppercase" : ""} ${truncateName ? "min-w-0 max-w-full" : ""} ${className}`}
      style={botChipStyle(palette, variant)}
      title={title}
    >
      {avatarEl}
      {label}
      {inTurn && <InTurnMark />}
    </span>
  );
}
