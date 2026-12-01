"use client";

import { createPortal } from "react-dom";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "@/lib/routing";
import { ChevronDown, EyeOff, Eye, ChevronLeft, ChevronRight } from "lucide-react";
import { BotAvatar, BotPickerAvatar, type BotAvatarProps } from "./chat/BotAvatar";
import { isOpsApprover } from "@/lib/botTags";
import { useStreamingBotIds } from "./chat/stream/useStreamingBotIds";
import { useBotColors } from "./chat/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { useBots, type BotRecord } from "@/lib/useBots";
import { usePreferences } from "@/lib/preferences";
import { BOT_ORDER_KEY, sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { useSetSelectedBot } from "./useSetSelectedBot";
import { useNavigateToBot } from "./useNavigateToBot";
import { useSplitView } from "./chat/useSplitView";
import type { BotSlug } from "@/lib/botSlug";

const HIDDEN_BOTS_KEY = "bawthub-hidden-bots";

interface BotDropdownProps {
  selectedBot: string;
  /** Where the dropdown opens relative to the trigger. Default "below". */
  direction?: "below" | "above";
  /** Optional class for the trigger button. */
  triggerClassName?: string;
  /** Show the bot name label next to the icon. Default false. */
  showLabel?: boolean;
  /** Size of the bot avatar in the trigger. Default "xs". */
  avatarSize?: BotAvatarProps["size"];
}

function BotDropdown({
  selectedBot,
  direction = "below",
  triggerClassName,
  showLabel = false,
  avatarSize = "xs",
}: BotDropdownProps) {
  const prefs = usePreferences();
  const pathname = usePathname();
  const setSelectedBot = useSetSelectedBot();
  const navigate = useNavigateToBot();
  const pinnedBot = useSplitView((s) => s.pinnedBot);
  const setPinnedBot = useSplitView((s) => s.setPinnedBot);
  const clearExtraPanes = useSplitView((s) => s.clearExtraPanes);
  const { bots } = useBots();
  const colorMap = useBotColors();
  const streamingBotIds = useStreamingBotIds();

  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number } | null>(null);
  const [mounted, setMounted] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [hoveredSlug, setHoveredSlug] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Hidden bots preference
  const hiddenBotsRaw = prefs.get<string[]>(HIDDEN_BOTS_KEY, []);
  const hiddenBots = useMemo(() => new Set(Array.isArray(hiddenBotsRaw) ? hiddenBotsRaw : []), [hiddenBotsRaw]);
  const hiddenCount = useMemo(() => bots.filter((b) => hiddenBots.has(b.slug)).length, [bots, hiddenBots]);

  // Bot order preference (shared botbar order)
  const botOrder = useBotOrder();

  const toggleHideBot = useCallback((slug: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = new Set(hiddenBots);
    if (next.has(slug)) {
      next.delete(slug);
    } else {
      next.add(slug);
    }
    prefs.set(HIDDEN_BOTS_KEY, Array.from(next));
  }, [hiddenBots, prefs]);

  const moveBotInGroup = useCallback((slug: string, direction: "up" | "down", groupItems: BotRecord[]) => {
    const slugs = groupItems.map((b) => b.slug);
    const idx = slugs.indexOf(slug);
    if (idx < 0) return;
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= slugs.length) return;
    // Build full order from current bots, applying the swap
    const allSlugs = bots.map((b) => b.slug);
    const fullOrder = botOrder.length > 0
      ? [...botOrder, ...allSlugs.filter((s) => !botOrder.includes(s))]
      : [...allSlugs];
    // Find the two slugs in fullOrder and swap them
    const fullIdxA = fullOrder.indexOf(slug);
    const fullIdxB = fullOrder.indexOf(slugs[swapIdx]);
    if (fullIdxA >= 0 && fullIdxB >= 0) {
      [fullOrder[fullIdxA], fullOrder[fullIdxB]] = [fullOrder[fullIdxB], fullOrder[fullIdxA]];
    }
    prefs.set(BOT_ORDER_KEY, fullOrder);
  }, [bots, botOrder, prefs]);

  useEffect(() => {
    // Use queueMicrotask so the setState happens in a callback (not the
    // effect body), satisfying react-hooks/set-state-in-effect.
    queueMicrotask(() => setMounted(true));
  }, []);

  const selectedBotData = bots.find((b) => b.slug === selectedBot) ?? null;
  const selectedBotName = selectedBotData?.name || selectedBot || "Select bot";

  const onBotChange = useCallback((botId: string) => {
    setSelectedBot(botId);
    setOpen(false);
    // Selecting from the pinned pane transfers the pin in place. The URL bot
    // remains the other pane, so the split stays open instead of collapsing or
    // swapping sides. Other chat pickers keep the normal URL-driven navigation.
    if (pinnedBot === selectedBot) {
      setPinnedBot(botId);
      return;
    }
    // On the chat surface, switch bots exactly like a sidebar rail click. A
    // plain switch closes a manual split; with an active pin, the URL drives the
    // unpinned pane and ChatSplitLayout resolves the split from there.
    if (pathname === "/chat" || pathname.startsWith("/chat/")) {
      if (!pinnedBot) clearExtraPanes();
      navigate(botId as BotSlug);
    }
  }, [setSelectedBot, pathname, pinnedBot, selectedBot, setPinnedBot, clearExtraPanes, navigate]);

  // Position the floating panel relative to the trigger button.
  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      if (!buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect();
      const menuWidth = Math.min(320, window.innerWidth - 16);
      const left = Math.min(Math.max(8, rect.right - menuWidth), window.innerWidth - menuWidth - 8);
      if (direction === "above") {
        // Anchor from bottom so the panel grows upward without needing its height.
        setPos({ bottom: window.innerHeight - rect.top + 8, left });
      } else {
        setPos({ top: rect.bottom + 8, left });
      }
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, direction]);

  // Click-outside to close.
  useEffect(() => {
    if (!open) return;
    const handler = (event: MouseEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target)) return;
      if (panelRef.current && !panelRef.current.contains(target)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  // Single flat list in the shared botbar order — no Chatbots/Agents split.
  // Reordering therefore spans the whole roster (matches the botbar), and we
  // drop the section headers/dividers to keep the popup tight.
  const orderedBots = useMemo(() => {
    const ordered = sortBySavedOrder(bots, botOrder);
    return showHidden ? ordered : ordered.filter((b) => !hiddenBots.has(b.slug));
  }, [bots, botOrder, hiddenBots, showHidden]);

  const defaultTriggerClass =
    "inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-caption text-white/90 transition-colors hover:bg-white/8 sm:px-1.5 sm:text-caption";

  const tileBase =
    "flex w-full flex-col items-center justify-center gap-1 rounded-lg px-0.5 py-1.5 text-center transition-colors";

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        title={`Bot: ${selectedBotName}`}
        aria-label={`Selected bot: ${selectedBotName}`}
        className={triggerClassName ?? defaultTriggerClass}
      >
        {mounted && <BotAvatar size={avatarSize} avatar={selectedBotData?.avatar} palette={null} opsApprover={isOpsApprover(selectedBotData)} />}
        {showLabel && (
          <span className="min-w-0 flex-col items-start leading-none flex">
            <span className="text-caption font-semibold uppercase tracking-[0.1em] text-white/42">Bot</span>
            <span className="max-w-[120px] truncate text-left text-white/92 sm:max-w-[160px]">{selectedBotName}</span>
          </span>
        )}
        {showLabel && (
          <ChevronDown className={`h-3.5 w-3.5 text-white/55 transition-transform ${open ? "rotate-180" : ""}`} />
        )}
      </button>

      {open && pos && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={panelRef}
              className="fixed z-[140] w-[min(20rem,calc(100vw-1rem))] max-h-[76vh] overflow-y-auto overscroll-contain touch-pan-y rounded-2xl border border-white/12 p-1.5 shadow-2xl backdrop-blur-xl"
              style={{
                ...(pos.top != null ? { top: `${pos.top}px` } : {}),
                ...(pos.bottom != null ? { bottom: `${pos.bottom}px` } : {}),
                left: `${pos.left}px`,
                maxHeight: "76vh",
                overflowY: "auto",
                WebkitOverflowScrolling: "touch",
                touchAction: "pan-y",
                background: "linear-gradient(180deg, rgba(12,12,18,0.97) 0%, rgba(10,10,15,0.92) 100%)",
                boxShadow:
                  "inset 0 1px 0 rgba(255,255,255,0.06), inset 0 0 0 1px rgba(255,255,255,0.04), 0 16px 40px rgba(0,0,0,0.55)",
              }}
            >
              {bots.length === 0 ? (
                <div className="px-2 py-1.5 text-caption text-white/55">Loading bots...</div>
              ) : (
                <div className="grid grid-cols-4 gap-0.5">
                  {orderedBots.map((bot, bi) => {
                    const isHidden = hiddenBots.has(bot.slug);
                    const isHovered = hoveredSlug === bot.slug;
                    const isFirst = bi === 0;
                    const isLast = bi === orderedBots.length - 1;
                    const isSelected = selectedBot === bot.slug;
                    return (
                      <div
                        key={bot.slug}
                        className="relative"
                        onMouseEnter={() => setHoveredSlug(bot.slug)}
                        onMouseLeave={() => setHoveredSlug(null)}
                      >
                        <button
                          type="button"
                          onClick={() => onBotChange(bot.slug)}
                          className={`${tileBase} ${
                            isSelected
                              ? "bg-white/[0.08] text-white ring-1 ring-white/35"
                              : "text-white/80 hover:bg-white/[0.06] hover:text-white"
                          } ${isHidden ? "opacity-45" : ""}`}
                        >
                          <BotPickerAvatar
                            avatar={bot.avatar}
                            avatarRender={bot.avatar_render}
                            palette={getPalette(colorMap, bot.color)}
                            size="lg"
                            selected={isSelected}
                            busy={streamingBotIds.has(bot.slug)}
                            opsApprover={isOpsApprover(bot)}
                          />
                          <span className="w-full truncate text-caption leading-tight">{bot.name}</span>
                        </button>
                        {/* Hover management: reorder + hide (desktop pointer only) */}
                        {isHovered && (
                          <div className="absolute right-1 top-1 flex items-center gap-0.5 rounded-md bg-black/45 px-0.5 py-0.5 backdrop-blur-sm">
                            {!isFirst && (
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); moveBotInGroup(bot.slug, "up", orderedBots); }}
                                className="rounded p-0.5 text-white/40 transition-colors hover:bg-white/10 hover:text-white/80"
                                title="Move earlier"
                              >
                                <ChevronLeft className="h-3 w-3" />
                              </button>
                            )}
                            {!isLast && (
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); moveBotInGroup(bot.slug, "down", orderedBots); }}
                                className="rounded p-0.5 text-white/40 transition-colors hover:bg-white/10 hover:text-white/80"
                                title="Move later"
                              >
                                <ChevronRight className="h-3 w-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => toggleHideBot(bot.slug, e)}
                              className={`rounded p-0.5 transition-colors ${
                                isHidden
                                  ? "text-white/70 hover:bg-white/10 hover:text-white"
                                  : "text-white/40 hover:bg-white/10 hover:text-white/80"
                              }`}
                              title={isHidden ? "Show bot" : "Hide bot"}
                            >
                              {isHidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {hiddenCount > 0 && (
                <div className="mt-1.5 border-t border-white/8 pt-1.5">
                  <button
                    type="button"
                    onClick={() => setShowHidden((v) => !v)}
                    className="flex w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-caption text-white/45 transition-colors hover:bg-white/[0.04] hover:text-white/70"
                  >
                    {showHidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                    <span>{showHidden ? "Showing" : "Show"} {hiddenCount} hidden bot{hiddenCount !== 1 ? "s" : ""}</span>
                  </button>
                </div>
              )}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

export default React.memo(BotDropdown);
