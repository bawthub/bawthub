"use client";

import type { ReactNode } from "react";
import { BotAvatar, type BotIdentitySize } from "@/lib/bots/BotAvatar";
import { botChipStyle, type BotColorPalette } from "@/lib/botColorUtils";

export type BotBadgeStatus = "working" | "idle" | "attention";

const STATUS = {
  working: { label: "Working", color: "#22c55e" },
  idle: { label: "Idle", color: "#94a3b8" },
  attention: { label: "Needs attention", color: "#ef4444" },
} as const;

const TEXT = {
  hero: "text-title",
  card: "text-reading",
  row: "text-body",
  inline: "text-body",
} as const;

/**
 * Bot-forward identity for cards, rows and rails. The size describes the
 * avatar, not the interactive hit area (callers keep buttons >= 44px).
 * Existing compact BotChip labels remain available for prose and chrome.
 */
export function BotBadge({
  name,
  avatar,
  avatarRender,
  palette,
  size = "row",
  status,
  model,
  orientation = "horizontal",
  avatarAdornment,
  className = "",
}: {
  name: string;
  avatar?: string | null;
  avatarRender?: string | null;
  palette: BotColorPalette | null;
  size?: BotIdentitySize;
  status?: BotBadgeStatus;
  model?: string | null;
  orientation?: "horizontal" | "vertical";
  /** Drawn over the avatar inside its `relative` box, e.g. BotRelayPulse (same name as BotChip). */
  avatarAdornment?: ReactNode;
  className?: string;
}) {
  const vertical = orientation === "vertical";
  return (
    <span className={`inline-flex min-w-0 max-w-full items-center ${vertical ? "flex-col gap-2 text-center" : "gap-3 text-left"} ${className}`}>
      <span className="relative shrink-0">
        <BotAvatar avatar={avatar} avatarRender={avatarRender} palette={palette} size={size} variant="rail" />
        {status && <span aria-hidden className="absolute bottom-0 right-0 h-3 w-3 rounded-full ring-2 ring-slate-950" style={{ backgroundColor: STATUS[status].color }} />}
        {avatarAdornment}
      </span>
      <span className={`flex min-w-0 flex-col ${vertical ? "items-center" : "items-start"}`}>
        <span className={`max-w-full truncate font-semibold leading-tight ${TEXT[size]}`} style={botChipStyle(palette, "plain")} title={name}>{name}</span>
        {(status || model) && (
          <span className="flex max-w-full items-center gap-1.5 text-caption leading-snug text-white/65">
            {status && <span className="shrink-0">{STATUS[status].label}</span>}
            {status && model && <span aria-hidden>·</span>}
            {model && <span className="min-w-0 truncate" title={model}>{model}</span>}
          </span>
        )}
      </span>
    </span>
  );
}
