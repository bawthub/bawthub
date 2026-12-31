"use client";

import { Bot, CircleHelp, Cog, ShieldCheck, User } from "lucide-react";
import { avatarStyle, type BotColorPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";
import { EMOJI_FONT, emojiForm } from "@/lib/ui/emojiFont";

const LEGACY_SIZES = {
  // `emoji` is `img` / 1.172: the emoji font draws 1.172em wide, so an emoji
  // not saved yet is the size its saved picture will be (TASK-4764).
  /** 16px — for nav/dropdown trigger buttons */
  xs: { outer: "w-4 h-4", icon: "w-2.5 h-2.5", img: "w-3 h-3", letter: "text-[10px]", emoji: "text-[10.2px]" },
  /** 20px — for bot list items */
  sm: { outer: "w-5 h-5", icon: "w-3 h-3", img: "w-3.5 h-3.5", letter: "text-[11px]", emoji: "text-[11.9px]" },
  /** 32px — general use */
  md: { outer: "w-8 h-8", icon: "w-4 h-4", img: "w-5 h-5", letter: "text-sm", emoji: "text-[17.1px]" },
  /** 36/40px — chat message bubbles */
  lg: { outer: "w-9 h-9 sm:w-10 sm:h-10", icon: "w-4 h-4 sm:w-5 sm:h-5", img: "w-6 h-6 sm:w-7 sm:h-7", letter: "text-base sm:text-lg", emoji: "text-[20.5px] sm:text-[23.9px]" },
  /** 40px — dashboard / header displays */
  xl: { outer: "w-10 h-10", icon: "w-5 h-5", img: "w-7 h-7", letter: "text-lg", emoji: "text-[23.9px]" },
  /** 56px — roster / picker tiles (large avatar, no badge) */
  "2xl": { outer: "w-14 h-14", icon: "w-7 h-7", img: "w-9 h-9", letter: "text-2xl", emoji: "text-[30.7px]" },
} as const;

/** Bot-focused surfaces use semantic sizes; legacy xs–2xl remain for existing UI. */
export const BOT_IDENTITY_SIZES = { hero: 64, card: 56, row: 40, inline: 32 } as const;
export type BotIdentitySize = keyof typeof BOT_IDENTITY_SIZES;

const SIZES = {
  ...LEGACY_SIZES,
  hero: { outer: "w-16 h-16", icon: "w-8 h-8", img: "w-11 h-11", letter: "text-[28px]", emoji: "text-[37.5px]" },
  card: LEGACY_SIZES["2xl"],
  row: LEGACY_SIZES.xl,
  inline: LEGACY_SIZES.md,
} as const;

/** Check if a string is an emoji (contains characters above basic ASCII). */
/** True when an avatar value is an emoji glyph (not an image URL/path or plain text). */
export function isEmoji(str: string): boolean {
  if (str.startsWith("http") || str.startsWith("/") || str.startsWith("data:") || str.includes(".")) return false;
  // Emoji codepoints are above U+00FF; plain letters/numbers are below
  return [...str].some((c) => (c.codePointAt(0) ?? 0) > 0xff);
}

export type EntityAvatarType = "user" | "bot" | "system" | "unknown";

export interface BotAvatarProps {
  avatar?: string | null;
  palette: BotColorPalette | null;
  size?: keyof typeof SIZES;
  className?: string;
  /** Entity type controls only the no-avatar glyph. Existing callers default
   *  to bot; message authors pass user/unknown explicitly. */
  entityType?: EntityAvatarType;
  /** Self-hosted render of ``avatar`` as a ``data:`` URL (Twemoji SVG for
   *  emoji, small WebP for images). When omitted, BotAvatar looks it up from
   *  the cached bots list. This is what keeps avatars off any external CDN. */
  avatarRender?: string | null;
  /** Override the circular background fill. Useful when the avatar sits inside
   *  a colored aura/glow and you want the bubble itself to recede. */
  bg?: string;
  /** Override the bubble's box-shadow (the inset highlights + drop shadow).
   *  Pass an empty string to remove the chrome entirely. */
  bubbleShadow?: string;
  /** Visual treatment. `rail` applies the dark bot-color-washed background +
   *  rail bubble shadow used across the bot rail, roster tiles, agent strip,
   *  timeline, and turn overlay — so those sites stop hand-wiring
   *  `bg={botRailAvatarBg(palette)} bubbleShadow={BOT_RAIL_BUBBLE_SHADOW}`.
   *  Explicit `bg`/`bubbleShadow` props still win. */
  variant?: "default" | "rail";
  /** The bot holds the `approve_ops` grant (TASK-1609): gold ring, plus a
   *  gold seal from `md` up. Callers pass `isOpsApprover(bot)`. The ring
   *  wraps the bubble, so `className` styles only the bubble: put layout or
   *  visibility classes (e.g. `sm:hidden`) on an element around the avatar.
   *  `"seal"` keeps the seal and accessible label but drops the ring, for
   *  surfaces where a ring around the avatar means "selected" (the bot rail,
   *  TASK-1660). */
  opsApprover?: boolean | "seal";
}

/** Seal box and icon per size; xs/sm are too small for a seal and show the ring only. */
const SEAL_SIZES: Partial<Record<keyof typeof SIZES, { box: string; icon: string }>> = {
  md: { box: "w-3.5 h-3.5 -top-0.5 -right-0.5", icon: "w-2.5 h-2.5" },
  inline: { box: "w-3.5 h-3.5 -top-0.5 -right-0.5", icon: "w-2.5 h-2.5" },
  lg: { box: "w-4 h-4 -top-0.5 -right-0.5", icon: "w-3 h-3" },
  xl: { box: "w-4 h-4 -top-0.5 -right-0.5", icon: "w-3 h-3" },
  row: { box: "w-4 h-4 -top-0.5 -right-0.5", icon: "w-3 h-3" },
  "2xl": { box: "w-5 h-5 -top-0.5 -right-0.5", icon: "w-3.5 h-3.5" },
  card: { box: "w-5 h-5 -top-0.5 -right-0.5", icon: "w-3.5 h-3.5" },
  hero: { box: "w-6 h-6 -top-1 -right-1", icon: "w-4 h-4" },
};

export const OPS_APPROVER_LABEL = "Ops approver";

/** The gold mark of a bot holding `approve_ops`, around its avatar bubble. */
function OpsApproverMark({ size, ring = true, children }: { size: keyof typeof SIZES; ring?: boolean; children: React.ReactNode }) {
  const seal = SEAL_SIZES[size];
  return (
    <span className={`relative inline-flex shrink-0 rounded-full${ring ? " grant-gold-ring" : ""}`} title={OPS_APPROVER_LABEL}>
      {children}
      {seal ? (
        <span
          className={`absolute z-30 flex items-center justify-center rounded-full grant-gold-seal ${seal.box}`}
          aria-hidden
        >
          <ShieldCheck className={seal.icon} strokeWidth={2.75} />
        </span>
      ) : null}
      <span className="sr-only">{OPS_APPROVER_LABEL}</span>
    </span>
  );
}

/** A self-hosted, safe-to-render image src: a ``data:`` URL or same-origin
 *  path. External http(s) URLs are intentionally excluded — the whole point
 *  is that nothing on the page fetches an avatar from the internet. */
function isSelfHostedSrc(str: string): boolean {
  return str.startsWith("data:") || str.startsWith("/");
}

const DEFAULT_BG = "rgba(255,255,255,0.07)";
const DEFAULT_BUBBLE_SHADOW =
  "inset 0 1px 0 rgba(255,255,255,0.22), inset 0 0 0 1px rgba(255,255,255,0.10), 0 1px 4px rgba(0,0,0,0.35)";

export const BOT_RAIL_BUBBLE_SHADOW =
  "inset 0 1px 0 rgba(255,255,255,0.10), inset 0 0 0 1px rgba(255,255,255,0.06), 0 2px 8px rgba(0,0,0,0.38)";

/** Semantic bot-rail status colors. Keep these fixed across bot palettes so
 *  in-progress and attention stay distinguishable at a glance. */
export const BOT_ACTIVITY_HOT = "#22c55e";
export const BOT_ACTIVITY_UNREAD = "#facc15";
export const BOT_ACTIVITY_FAILED = "#ef4444";

export function botAvatarColorAlpha(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function botRailAvatarBg(palette: BotColorPalette): string {
  return (
    `radial-gradient(circle at 34% 24%, ${botAvatarColorAlpha(palette.accentColor, 0.20)}, transparent 50%), ` +
    `linear-gradient(to bottom right, ${botAvatarColorAlpha(palette.hex, 0.22)} 0%, rgba(2, 6, 23, 0.94) 46%, rgba(0, 0, 0, 0.96) 100%)`
  );
}

export function botRailAuraShadow(
  palette: BotColorPalette,
  state: "idle" | "selected" | "streaming",
): string {
  if (state === "streaming") {
    return (
      `0 0 5px 0 ${botAvatarColorAlpha(palette.hex, 0.5)}, ` +
      `0 0 3px 0 ${botAvatarColorAlpha(palette.accentColor, 0.35)}`
    );
  }
  if (state === "selected") {
    return (
      `0 0 4px 0 ${botAvatarColorAlpha(palette.hex, 0.4)}, ` +
      `0 0 2px 0 ${botAvatarColorAlpha(palette.accentColor, 0.3)}`
    );
  }
  return `0 0 4px 0 ${botAvatarColorAlpha(palette.hex, 0.28)}`;
}

export function botRailSelectionShadow(palette: BotColorPalette): string {
  return (
    `inset 0 0 0 1.5px ${botAvatarColorAlpha(palette.avatarFrom, 0.72)}, ` +
    `inset 0 0 7px ${botAvatarColorAlpha(palette.hex, 0.24)}, ` +
    `0 0 5px ${botAvatarColorAlpha(palette.hex, 0.18)}`
  );
}

export interface BotPickerAvatarProps {
  avatar?: string | null;
  avatarRender?: string | null;
  palette: BotColorPalette;
  size?: BotAvatarProps["size"];
  selected?: boolean;
  busy?: boolean;
  /** Last turn failed — blinking red pip. `busy` wins (a new turn is running). */
  failed?: boolean;
  /** Rails always show an idle pip; compact/full tiles only show active work. */
  showIdleStatus?: boolean;
  /** approve_ops holder: seal and label only. A picker draws its own ring for
   *  "selected", so a gold ring here reads as a second selection (TASK-1660). */
  opsApprover?: boolean;
}

/**
 * Shared bot-picker identity chrome. Layouts may differ (rail, compact grid,
 * full tile), but avatar wash, aura, selection rim, and activity pip do not.
 */
export function BotPickerAvatar({
  avatar,
  avatarRender,
  palette,
  size = "md",
  selected = false,
  busy = false,
  failed = false,
  showIdleStatus = false,
  opsApprover = false,
}: BotPickerAvatarProps) {
  const pip = busy ? "busy" : failed ? "failed" : showIdleStatus ? "idle" : null;
  const pipColor = pip === "busy" ? BOT_ACTIVITY_HOT : pip === "failed" ? BOT_ACTIVITY_FAILED : null;
  const auraState = busy ? "streaming" : selected ? "selected" : "idle";
  return (
    <span className="relative inline-flex shrink-0 rounded-full">
      <span
        aria-hidden
        className={`pointer-events-none absolute inset-0 rounded-full ${
          busy ? "animate-aura-breathe" : "animate-aura-idle"
        }`}
        style={{
          boxShadow: botRailAuraShadow(palette, auraState),
          transition: "box-shadow 500ms ease",
        }}
      />
      <BotAvatar
        avatar={avatar}
        avatarRender={avatarRender}
        palette={palette}
        size={size}
        variant="rail"
        opsApprover={opsApprover ? "seal" : false}
      />
      {selected && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 z-10 rounded-full"
          style={{ boxShadow: botRailSelectionShadow(palette) }}
        />
      )}
      {pip && (
        <span
          aria-hidden
          className={`absolute bottom-0 right-0 z-20 block h-2.5 w-2.5 rounded-full ring-2 ring-slate-900 ${
            pip === "busy" ? "animate-status-pulse" : pip === "failed" ? "animate-status-blink motion-reduce:animate-none" : ""
          }`}
          style={{
            background: pipColor ?? "rgba(255,255,255,0.18)",
            boxShadow: pipColor
              ? `0 0 8px ${botAvatarColorAlpha(pipColor, 0.95)}, 0 0 3px ${botAvatarColorAlpha(pipColor, 1)}`
              : undefined,
          }}
        />
      )}
    </span>
  );
}

export function BotAvatar({
  avatar,
  palette,
  size = "md",
  className = "",
  entityType = "bot",
  avatarRender,
  bg,
  bubbleShadow,
  variant = "default",
  opsApprover = false,
}: BotAvatarProps) {
  const { outer, icon, img, letter, emoji } = SIZES[size];
  const baseClass = `flex-shrink-0 flex items-center justify-center ${outer}${className ? ` ${className}` : ""}`;
  const trimmed = avatar?.trim();

  // `rail` treatment: default the bubble bg/shadow to the shared rail look
  // (explicit props still override). Only applies when a palette is available.
  const effectiveBg = bg ?? (variant === "rail" && palette ? botRailAvatarBg(palette) : undefined);
  const effectiveBubbleShadow = bubbleShadow ?? (variant === "rail" ? BOT_RAIL_BUBBLE_SHADOW : undefined);

  // Resolve the self-hosted render: explicit prop wins; otherwise look it up
  // from the cached bots list by matching the avatar value. This is the ONLY
  // avatar image source — no external CDN is ever contacted.
  const { bots } = useBots();
  const resolvedRender =
    avatarRender?.trim() ||
    (trimmed ? bots.find((b) => (b.avatar ?? "").trim() === trimmed)?.avatar_render ?? null : null);

  if (trimmed) {
    // Priority: self-hosted render (data URL) → same-origin image path →
    // emoji font → letter. Never an external http(s) fetch.
    const src = resolvedRender || (isSelfHostedSrc(trimmed) ? trimmed : null);
    const content = src ? (
      // NEVER lazy-load this. `src` is always a `data:` URL or a same-origin
      // path (see isSelfHostedSrc) — there is no network fetch to defer, so
      // `loading="lazy"` bought nothing and cost a paint. It deferred decode
      // until the browser decided the element was in-viewport, and the live
      // in-flight bubble mounts at the very bottom of the transcript, below
      // the fold, one frame before the scroll-lock pins it into view. Result:
      // a bare circle (translucent fill + inset rim, no glyph) that popped in
      // its emoji a beat later, on every single turn.
      <img
        src={src}
        alt=""
        className={`${img} select-none pointer-events-none`}
        style={{ WebkitTouchCallout: "none" } as React.CSSProperties}
        draggable={false}
        loading="eager"
        decoding="sync"
      />
    ) : isEmoji(trimmed) ? (
      // No render yet (e.g. live editor preview before save, or offline at
      // assignment time) — the emoji font has the same drawings (TASK-4764),
      // which sit a touch above the middle of a line.
      <span
        className={`${emoji} relative top-[0.018em] select-none leading-none`}
        style={{ fontFamily: EMOJI_FONT }}
      >
        {emojiForm(trimmed)}
      </span>
    ) : (
      <span className={`${letter} font-bold text-white/80 select-none leading-none`}>{trimmed}</span>
    );

    const bubble = (
      <div
        className={`${baseClass} rounded-full overflow-hidden`}
        style={{
          background: effectiveBg ?? DEFAULT_BG,
          boxShadow: effectiveBubbleShadow ?? DEFAULT_BUBBLE_SHADOW,
        }}
      >
        {content}
      </div>
    );
    return opsApprover ? <OpsApproverMark size={size} ring={opsApprover !== "seal"}>{bubble}</OpsApproverMark> : bubble;
  }

  // Generic fallback: preserve entity type without inventing a person.
  const FallbackIcon = entityType === "user" ? User : entityType === "bot" ? Bot : entityType === "system" ? Cog : CircleHelp;
  const fallback = (
    <div className={`${baseClass} rounded-full`} style={avatarStyle(palette)}>
      <FallbackIcon className={`${icon} text-white`} aria-hidden />
    </div>
  );
  return opsApprover ? <OpsApproverMark size={size} ring={opsApprover !== "seal"}>{fallback}</OpsApproverMark> : fallback;
}
