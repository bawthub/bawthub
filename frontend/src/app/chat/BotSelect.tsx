"use client";

import { Check, ChevronDown } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import AnchoredPopover from "@/app/AnchoredPopover";
import { BotAvatar } from "./BotAvatar";
import { BotChip } from "./BotChip";
import { useBotColors } from "./useBotColors";
import { getPalette, type BotColorMap } from "@/lib/botColorUtils";
import { isAgentBot, type BotRecord } from "@/lib/useBots";

/**
 * BotSelect — the shared glassy bot-picker dropdown (part of the bot-display
 * suite). Composes AnchoredPopover + BotChip/BotAvatar so every "choose a bot"
 * control looks and behaves the same. Compact, content-sized panel (no w-max
 * bloat), translucent glass surface, rounded padded rows with hover, subtle
 * active check.
 */

type Size = "sm" | "md";

const TRIGGER: Record<Size, string> = {
  sm: "gap-1.5 px-2.5 py-1.5 text-caption",
  md: "gap-2 px-3 py-2 text-label",
};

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
  /** Split options into Chatbots / Agents sections. */
  groupByKind?: boolean;
  align?: "left" | "right";
  direction?: "below" | "above";
  size?: Size;
  disabled?: boolean;
  /** Extra classes on the trigger button. */
  className?: string;
  /**
   * z-index class for the portaled panel. Default `z-[140]` sits above page
   * chrome. Raise it (e.g. `z-[1100]`) when the trigger lives inside a modal
   * so the dropdown clears the modal's own stacking layer.
   */
  zClassName?: string;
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
  groupByKind = false,
  align = "left",
  direction = "below",
  size = "sm",
  disabled = false,
  className = "",
  zClassName = "z-[140]",
  panelClassName = "",
  ariaLabel = "Select bot",
}: BotSelectProps) {
  const fallbackColorMap = useBotColors();
  const colorMap = colorMapProp ?? fallbackColorMap;
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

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
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center rounded-lg border border-white/12 bg-white/[0.05] text-white/80 transition hover:bg-white/[0.09] active:bg-white/[0.12] disabled:cursor-not-allowed disabled:opacity-40 ${TRIGGER[size]} ${className}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
      >
        {current ? (
          <BotChip
            name={current.name}
            palette={currentPalette}
            avatar={current.avatar}
            avatarRender={current.avatar_render}
            size="xs"
            variant="plain"
            truncateName
          />
        ) : (
          <span className="truncate text-white/50">{placeholder}</span>
        )}
        <ChevronDown
          className={`ml-1 h-3 w-3 shrink-0 text-white/45 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={buttonRef}
        align={align}
        direction={direction}
        className={`${zClassName} max-h-[60vh] w-max min-w-[8rem] max-w-[13rem] overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-slate-900/75 p-1.5 shadow-2xl shadow-black/60 ring-1 ring-inset ring-white/[0.06] backdrop-blur-2xl ${panelClassName}`}
      >
        {/* The list is portaled to <body>, so a pointerdown here lands outside
            any popover or modal that closes on an outside pointerdown (the
            All Tasks Filters menu), which would unmount this picker before
            the option's click. Same guard as lib/ui Select. */}
        <div role="listbox" aria-label={ariaLabel} onPointerDown={(e) => e.stopPropagation()}>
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
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-label transition ${
                      active
                        ? "bg-white/[0.10] text-white"
                        : "text-white/75 hover:bg-white/[0.06] hover:text-white"
                    }`}
                  >
                    <BotAvatar
                      avatar={bot.avatar}
                      avatarRender={bot.avatar_render}
                      palette={palette}
                      size="xs"
                    />
                    <span className="truncate">{bot.name}</span>
                    {active && (
                      <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-cyan-300/80" />
                    )}
                  </button>
                );
              })}
            </div>
          ))}
          {bots.length === 0 && (
            <div className="px-2 py-2 text-caption text-white/40">No bots available</div>
          )}
        </div>
      </AnchoredPopover>
    </>
  );
}
