import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { AnchoredBotCard } from "../../../FloatingBotList";
import { useLongPress } from "../../../longPress";
import { isActionCardKey } from "../../../railAvatarKeys";
import { useRailHover } from "../../../railHover";
import type { BotSlug } from "@/lib/botSlug";

type CampusBotCard = AnchoredBotCard & { slot: HTMLElement };

export function useCampusBotCard() {
  const [card, setCard] = useState<CampusBotCard | null>(null);
  const nextId = useRef(0);
  const hovered = useRef<HTMLButtonElement | null>(null);

  const close = useCallback(() => setCard(null), []);
  const open = useCallback((trigger: HTMLButtonElement, hover?: AnchoredBotCard["hover"], focusCard = false) => {
    const slug = trigger.dataset.campusBotSlug as BotSlug | undefined;
    const slot = trigger.closest<HTMLElement>("[data-campus-bot-slot]");
    if (!slug || !slot?.isConnected) return;
    const { left, top, right, bottom, width, height } = slot.getBoundingClientRect();
    const request: CampusBotCard = {
      id: ++nextId.current, slug, trigger, slot, hover, focusCard,
      portal: trigger.closest<HTMLElement>("[data-popup-panel]") ?? undefined,
      anchor: { left, top, right, bottom, width, height },
    };
    setCard((current) => (hover && current?.trigger === trigger && current.hover === hover ? current : request));
  }, []);
  const hover = useRailHover({
    openAtRail: () => { if (hovered.current) open(hovered.current, hover); },
    close,
  });
  const longPress = useLongPress((trigger) => open(trigger as HTMLButtonElement));

  const dismiss = useCallback(() => {
    hover.cancel();
    hovered.current = null;
    longPress.cancel();
    close();
  }, [hover, longPress, close]);
  const onDismiss = useCallback((id: number) => setCard((current) => current?.id === id ? null : current), []);

  // Watch the stationary slot, not the avatar inside it. A toss animates the
  // avatar without moving its slot; a real relocation moves the whole slot.
  useEffect(() => {
    if (!card) return;
    const { slot, anchor } = card;
    let frame = requestAnimationFrame(function checkAnchor() {
      const rect = slot.getBoundingClientRect();
      if (!slot.isConnected || Math.abs(rect.left - anchor.left) > 2 || Math.abs(rect.top - anchor.top) > 2) {
        dismiss();
      } else {
        frame = requestAnimationFrame(checkAnchor);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [card, dismiss]);

  return {
    card, dismiss, onDismiss, longPress,
    onPointerEnter: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType !== "mouse" || event.buttons !== 0) return;
      hovered.current = event.currentTarget;
      hover.itemEnter();
    },
    onPointerLeave: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType !== "mouse" || hovered.current !== event.currentTarget) return;
      hovered.current = null;
      hover.itemLeave();
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (!isActionCardKey(event)) return;
      event.preventDefault();
      dismiss();
      open(event.currentTarget, undefined, true);
    },
  };
}
