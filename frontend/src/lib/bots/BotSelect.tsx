"use client";

import { Check, ChevronDown } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import { BotAvatar } from "./BotAvatar";
import { BotChip } from "./BotChip";
import { useBotColors } from "./useBotColors";
import { useBotListMessage } from "./useBotListMessage";
import { getPalette, type BotColorMap } from "@/lib/botColorUtils";
import { isAgentBot, type BotRecord } from "@/lib/useBots";

/**
 * BotSelect — the shared glassy bot-picker dropdown (part of the bot-display
 * suite). Composes AnchoredPopover + BotChip/BotAvatar so every "choose a bot"
 * control looks and behaves the same. Compact, content-sized panel (no w-max
 * bloat), translucent glass surface, rounded padded rows with hover, subtle
 * active check.
 */

/** "lg" leads a page: a 48px button, and rows with large avatars. */
type Size = "sm" | "md" | "lg";

const SMALL_TRIGGER = "rounded-lg border-white/12 bg-white/[0.05] text-white/80 hover:bg-white/[0.09] active:bg-white/[0.12]";
const TRIGGER: Record<Size, string> = {
  sm: `gap-1.5 px-2.5 py-1.5 text-caption ${SMALL_TRIGGER}`,
  md: `gap-2 px-3 py-2 text-label ${SMALL_TRIGGER}`,
  lg: "min-h-12 justify-center gap-2 rounded-2xl border-white/20 bg-white/[0.08] px-4 text-reading font-semibold text-white hover:bg-white/[0.14] active:bg-white/[0.18] focus-visible:outline-2 focus-visible:outline-cyan-300",
};
/** Narrowest panel at "lg"; it is never narrower than its button. */
const LARGE_PANEL = 250;

export interface BotSelectProps {
  /** Options to choose from. */
  bots: BotRecord[];
  /** Currently selected bot slug (or null/empty for none). */
  value?: string | null;
  onChange: (slug: string) => void;
  /** Color map; falls back to the shared useBotColors() hook. */
  colorMap?: BotColorMap;
  /** Trigger text when nothing is selected. */
  placeholder?: string;
  /** Says what the button does instead of the current bot, where the page already shows it. */
  triggerLabel?: string;
  /** Split options into Chatbots / Agents sections. */
  groupByKind?: boolean;
  align?: "left" | "right";
  direction?: "below" | "above";
  size?: Size;
  disabled?: boolean;
  /** Extra classes on the trigger button. */
  className?: string;
  /** Extra classes on the portaled panel (use `!` to override its defaults). */
  panelClassName?: string;
  ariaLabel?: string;
}

export function BotSelect({
  bots,
  value,
  onChange,
  colorMap: colorMapProp,
  placeholder = "Select bot…",
  triggerLabel,
  groupByKind = false,
  align = "left",
  direction = "below",
  size = "sm",
  disabled = false,
  className = "",
  panelClassName = "",
  ariaLabel = "Select bot",
}: BotSelectProps) {
  const fallbackColorMap = useBotColors();
  const colorMap = colorMapProp ?? fallbackColorMap;
  const emptyMessage = useBotListMessage("No bots available");
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const large = size === "lg";
  const [panelWidth, setPanelWidth] = useState(LARGE_PANEL);

  const current = useMemo(
    () => bots.find((b) => b.slug === value) ?? null,
    [bots, value],
  );

  const groups = useMemo(() => {
    if (!groupByKind) return [{ label: undefined as string | undefined, items: bots }];
    const chat: BotRecord[] = [];
    const agent: BotRecord[] = [];
    for (const b of bots) (isAgentBot(b) ? agent : chat).push(b);
    const both = chat.length > 0 && agent.length > 0;
    return [
      { label: both ? "Chatbots" : undefined, items: chat },
      { label: both ? "Agents" : undefined, items: agent },
    ].filter((g) => g.items.length > 0);
  }, [bots, groupByKind]);

  const handleSelect = useCallback(
    (slug: string) => {
      onChange(slug);
      setOpen(false);
    },
    [onChange],
  );

  const currentPalette = current ? getPalette(colorMap, current.color) : null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        onClick={(e) => {
          setPanelWidth(Math.max(LARGE_PANEL, e.currentTarget.offsetWidth));
          setOpen((v) => !v);
        }}
        className={`inline-flex max-w-full items-center border transition disabled:cursor-not-allowed disabled:opacity-40 ${TRIGGER[size]} ${className}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
      >
        {triggerLabel ? <span className="truncate">{triggerLabel}</span> : current ? (
          <BotChip
            name={current.name}
            palette={currentPalette}
            avatar={current.avatar}
            avatarRender={current.avatar_render}
            size="xs"
            variant="plain"
            title={current.name}
            truncateName
          />
        ) : (
          <span className="truncate text-white/50">{placeholder}</span>
        )}
        <ChevronDown
          className={`shrink-0 transition-transform ${large ? "h-5 w-5" : "ml-1 h-3 w-3 text-white/45"} ${open ? "rotate-180" : ""}`}
        />
      </button>

      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={buttonRef}
        align={align}
        direction={direction}
        className={`max-h-[60vh] w-max min-w-[8rem] ${large ? "max-w-[calc(100vw-1rem)]" : "max-w-[13rem]"} overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-slate-900/75 p-1.5 shadow-2xl shadow-black/60 ring-1 ring-inset ring-white/[0.06] backdrop-blur-2xl ${panelClassName}`}
      >
        {/* The list is portaled to <body>, so a pointerdown here lands outside
            any popover or modal that closes on an outside pointerdown (the
            All Tasks Filters menu), which would unmount this picker before
            the option's click. Same guard as lib/ui Select. */}
        {/* 14px: the panel's own padding and border, which its button's width already covers. */}
        <div role="listbox" aria-label={ariaLabel} onPointerDown={(e) => e.stopPropagation()}
          style={large ? { width: panelWidth - 14 } : undefined}>
          {groups.map((group, gi) => (
            <div key={group.label ?? gi} className={gi > 0 ? "mt-1" : undefined}>
              {group.label && (
                <div className="px-2 pb-1 pt-1.5 text-caption font-semibold uppercase tracking-wider text-white/35">
                  {group.label}
                </div>
              )}
              {group.items.map((bot) => {
                const palette = getPalette(colorMap, bot.color);
                const active = bot.slug === value;
                return (
                  <button
                    key={bot.slug}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => handleSelect(bot.slug)}
                    className={`flex w-full items-center rounded-lg text-left transition ${large ? "min-h-[52px] gap-3 px-2 text-body" : "gap-2 px-2 py-1.5 text-label"} ${
                      active
                        ? "bg-white/[0.10] text-white"
                        : "text-white/75 hover:bg-white/[0.06] hover:text-white"
                    }`}
                  >
                    <BotAvatar
                      avatar={bot.avatar}
                      avatarRender={bot.avatar_render}
                      palette={palette}
                      size={large ? "row" : "xs"}
                    />
                    <span className="truncate">{bot.name}</span>
                    {active && (
                      <Check className={`ml-auto shrink-0 text-cyan-300/80 ${large ? "h-5 w-5" : "h-3.5 w-3.5"}`} />
                    )}
                  </button>
                );
              })}
            </div>
          ))}
          {bots.length === 0 && (
            <div className="px-2 py-2 text-caption text-white/40">{emptyMessage}</div>
          )}
        </div>
      </AnchoredPopover>
    </>
  );
}
