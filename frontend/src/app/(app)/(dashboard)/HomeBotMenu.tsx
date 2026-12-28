"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal, PersonStanding, Phone, Pin, PinOff } from "lucide-react";
import { useCallAction } from "@/app/useCallAction";
import { useVoiceConfigured } from "@/app/VoiceCapability";
import { useLiveCallBot } from "@/app/voiceCallControls";
import { BotChip } from "@/lib/bots/BotChip";
import type { BotColorPalette } from "@/lib/botColorUtils";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { placeHomeBotMenu } from "./homeBotMenuPlacement";

const ITEMS = "[role=menuitem]:not(:disabled)";
const ROW =
  "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-body font-medium hover:bg-white/[0.06] focus-visible:bg-white/[0.08] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45";

export interface HomeBotMenuProps {
  slug: string;
  name: string;
  avatar?: string | null;
  avatarRender?: string | null;
  palette: BotColorPalette | null;
  pinned: boolean;
  /** The tile the menu belongs to: placement anchor and focus return target. */
  anchor: HTMLElement;
  onViewAvatar: () => void;
  onTogglePin: () => void;
  /** Hand off to the shared bot action card (the bot bar's), anchored at the tile. */
  onMoreActions: () => void;
  onClose: (opts?: { restoreFocus?: boolean }) => void;
}

/**
 * Home's own bot menu (TASK-1668): call the bot or see its avatar, and Pin/Unpin,
 * a Home-only preference, labelled so it can't be read as the bot bar's order or
 * the split-view chat-pane pin. The shared action card stays one item away.
 * A plain tap on the tile opens the chat, so that isn't repeated here.
 */
export default function HomeBotMenu({
  slug, name, avatar, avatarRender, palette, pinned, anchor, onViewAvatar, onTogglePin, onMoreActions, onClose,
}: HomeBotMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const voiceConfigured = useVoiceConfigured();
  const { ref: callRef, ...call } = useCallAction({ botId: slug, startSource: "home-menu", endSource: "home-menu", onClose: () => onClose({ restoreFocus: true }) });
  // During a call the avatar page shows the bot on the call, so another bot's can't be opened.
  const callBot = useLiveCallBot();
  const avatarBusy = callBot !== null && callBot !== slug;
  const [position, setPosition] = useState<{ left: number; top: number; width: number } | null>(null);

  const place = useCallback(() => {
    const rect = anchor.getBoundingClientRect();
    const height = menuRef.current?.offsetHeight ?? 160;
    setPosition(placeHomeBotMenu(rect, height, { width: window.innerWidth, height: window.innerHeight }));
  }, [anchor]);

  useLayoutEffect(() => { place(); }, [place]);
  // Re-measure once rendered: the first pass only had an estimated height.
  useLayoutEffect(() => { if (position) place(); }, [position === null]); // eslint-disable-line react-hooks/exhaustive-deps

  // Focus once placed: the unplaced first pass is visibility:hidden, which can't take focus.
  const placed = position !== null;
  useEffect(() => {
    if (placed) menuRef.current?.querySelector<HTMLButtonElement>(ITEMS)?.focus({ preventScroll: true });
  }, [placed]);

  useOverlayEscape(true, () => onClose({ restoreFocus: true }));
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onScroll = (event: Event) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose, place]);

  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>(ITEMS) ?? [])];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const move = (next: number) => { event.preventDefault(); items[(next + items.length) % items.length]?.focus(); };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(items.length - 1);
    else if (event.key === "Tab") { event.preventDefault(); onClose({ restoreFocus: true }); }
  };

  if (typeof document === "undefined") return null;
  const PinIcon = pinned ? PinOff : Pin;
  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={`${name} on Home`}
      onKeyDown={onMenuKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      className="floating-glass-surface fixed z-popup rounded-xl border p-1.5 text-white/90 shadow-xl select-none"
      style={position
        ? { left: position.left, top: position.top, width: position.width }
        : { left: -9999, top: -9999, visibility: "hidden" }}
    >
      <div className="flex items-center gap-2 px-2 pb-1.5 pt-1">
        <BotChip name={name} avatar={avatar} avatarRender={avatarRender} palette={palette} size="sm" variant="plain" />
        {pinned && <span className="ml-auto text-caption font-medium uppercase tracking-wide text-cyan-200/80">Pinned</span>}
      </div>
      {voiceConfigured && (
        <button ref={callRef} type="button" role="menuitem" disabled={call.disabled} title={call.title} onClick={call.onClick} className={ROW}>
          <Phone className={`h-4 w-4 shrink-0 ${call.inCall ? "text-rose-300" : "text-cyan-200"}`} aria-hidden="true" />
          {call.label}
        </button>
      )}
      <button type="button" role="menuitem" disabled={avatarBusy} title={avatarBusy ? "The avatar is showing the bot on your call" : undefined} onClick={() => { onClose(); onViewAvatar(); }} className={ROW}>
        <PersonStanding className="h-4 w-4 shrink-0 text-cyan-200" aria-hidden="true" />
        View avatar
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => { onTogglePin(); onClose({ restoreFocus: true }); }}
        className="flex min-h-11 w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-white/[0.06] focus-visible:bg-white/[0.08] focus-visible:outline-none"
      >
        <PinIcon className="mt-0.5 h-4 w-4 shrink-0 text-cyan-200" aria-hidden="true" />
        <span className="min-w-0">
          <span className="block text-body font-medium">{pinned ? "Unpin from front of Home" : "Pin to front of Home"}</span>
          <span className="block text-caption text-white/60">
            {pinned ? "Back to most-recent order." : "Stays first on Home, whatever was active last."}
          </span>
        </span>
      </button>
      <div className="mx-2 my-1 border-t border-white/10" aria-hidden="true" />
      <button
        type="button"
        role="menuitem"
        onClick={() => { onClose(); onMoreActions(); }}
        className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-body text-white/80 hover:bg-white/[0.06] focus-visible:bg-white/[0.08] focus-visible:outline-none"
      >
        <MoreHorizontal className="h-4 w-4 shrink-0 text-white/60" aria-hidden="true" />
        More bot actions…
      </button>
    </div>,
    document.body,
  );
}
