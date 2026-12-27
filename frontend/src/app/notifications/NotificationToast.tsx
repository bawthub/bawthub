"use client";

import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { X } from "lucide-react";
import { isSwipeGesture, isUpwardDrag, releaseVelocity, swipeOffset, swipeOutcome } from "./swipeDismiss";
import Link from "@/lib/AppLink";
import { RelayLane } from "./InterBotRelay";
import { TONE } from "./NotificationItem";
import type { Notification } from "@/lib/notifications/useNotificationStore";

const BAR = {
  info: "bg-sky-300/70",
  success: "bg-emerald-300/70",
  warning: "bg-amber-300/70",
  error: "bg-red-300/70",
} as const;

interface ToastProps {
  notification: Notification;
  onOpen: () => void;
  onDismiss: (id: string) => void;
  /** Swiping one bot pill up clears them all, folded ones included. */
  onDismissRelays: () => void;
  foldedCount?: number;
}

const COUNT_BADGE = "flex h-5 min-w-5 items-center justify-center rounded-full border border-white/20 bg-slate-900 px-1 font-mono text-caption tabular-nums text-white/90 shadow-sm";

/** Takes no row width. On relay pills the badge itself opens the log, but its
 * target is only the visible badge so it never takes taps from the bot links
 * around it (the pill's label carries the count for assistive tech). */
function FoldedCount({ count, onOpen }: { count: number; onOpen?: () => void }) {
  if (count === 0) return null;
  if (onOpen) return <button type="button" onClick={onOpen} tabIndex={-1} aria-hidden="true" title="Open event log"
    className={`absolute left-0 top-0 z-10 ${COUNT_BADGE}`}>+{count}</button>;
  return <span className="pointer-events-none absolute left-0 top-0 z-10">
    <span aria-hidden="true" className={COUNT_BADGE}>+{count}</span>
  </span>;
}

/** Visual countdown only; NotificationHost owns wall-clock expiry. */
function DecayClock({ notification, hidden = false }: Pick<ToastProps, "notification"> & { hidden?: boolean }) {
  if (notification.durationMs === null) return null;
  return (
    // Keyed by createdAt so an in-place lifecycle update restarts the clock.
    <span key={notification.createdAt} aria-hidden="true"
      className={`event-decay-bar absolute bottom-0 left-0 h-0.5 w-full origin-left ${hidden ? "opacity-0" : BAR[notification.tone]}`}
      style={{ "--event-decay-ms": `${notification.durationMs}ms` } as CSSProperties} />
  );
}

/** Folded count as a sender-avatar badge, sized and styled like the target's
 * status badge. Visual only: the pill's log button label carries the count. */
function SenderCountBadge({ count }: { count: number }) {
  return <span aria-hidden="true"
    className="pointer-events-none absolute -bottom-1 -right-1 z-10 flex h-4 min-w-4 items-center justify-center rounded-full bg-slate-900 px-1 font-mono text-caption font-semibold leading-none tabular-nums text-white ring-1 ring-white/15">
    +{count}
  </span>;
}

/** Touch-only swipe-up dismiss. The pill follows the finger upward via `top`
 * (no transform: the pill's glass fill uses backdrop-filter). Native
 * horizontal panning stays with the page (touch-action: pan-x). */
function useSwipeDismiss(pillRef: RefObject<HTMLElement | null>, onDismiss: () => void) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gesture = useRef<{ id: number; x: number; y: number; lastY: number; lastT: number; velocity: number; swiping: boolean; upward: boolean } | null>(null);
  const suppressClick = useRef(false);

  // Claim the upward swipe from the browser. Otherwise a fast flick leaves its
  // scroll momentum running, and for about a second the next tap only stops
  // that instead of pressing the menu underneath. React's touch listeners are
  // passive, so this one is attached by hand.
  useEffect(() => {
    const pill = pillRef.current;
    if (!pill) return;
    const claim = (event: TouchEvent) => {
      if (event.cancelable && gesture.current?.swiping && gesture.current.upward) event.preventDefault();
    };
    pill.addEventListener("touchmove", claim, { passive: false });
    return () => pill.removeEventListener("touchmove", claim);
  }, [pillRef]);

  const end = (event: ReactPointerEvent, cancelled: boolean) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    gesture.current = null;
    setDragging(false);
    const outcome = cancelled ? "snap" : swipeOutcome(event.clientX - g.x, event.clientY - g.y, releaseVelocity(g.velocity, g.lastT, event.timeStamp));
    if (g.swiping) suppressClick.current = true;
    if (outcome === "dismiss") onDismiss();
    else setOffset(0);
  };

  return {
    offset, dragging,
    handlers: {
      onPointerDown(event: ReactPointerEvent) {
        if (event.pointerType !== "touch" || !event.isPrimary) return;
        suppressClick.current = false;
        gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY,
          lastY: event.clientY, lastT: event.timeStamp, velocity: 0, swiping: false, upward: false };
      },
      onPointerMove(event: ReactPointerEvent) {
        const g = gesture.current;
        if (!g || g.id !== event.pointerId) return;
        const dt = event.timeStamp - g.lastT;
        if (dt > 0) g.velocity = (event.clientY - g.lastY) / dt;
        g.lastY = event.clientY;
        g.lastT = event.timeStamp;
        if (!g.swiping && isSwipeGesture(event.clientX - g.x, event.clientY - g.y)) {
          g.swiping = true;
          setDragging(true);
          (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
        }
        // Sideways-dominant movement still counts as a swipe (no tap), but the pill stays put.
        g.upward = isUpwardDrag(event.clientX - g.x, event.clientY - g.y);
        if (g.swiping) setOffset(g.upward ? swipeOffset(event.clientY - g.y) : 0);
      },
      onPointerUp(event: ReactPointerEvent) { end(event, false); },
      onPointerCancel(event: ReactPointerEvent) { end(event, true); },
      // A swipe must not also open the log or follow a bot link.
      onClickCapture(event: ReactMouseEvent) {
        if (!suppressClick.current) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}

/** One self-contained pill: recipient badges carry state; details live in the log. */
function RelayToast({ notification, onOpen, onDismiss, onDismissRelays, foldedCount = 0 }: ToastProps) {
  const relay = notification.relay!;
  const pillRef = useRef<HTMLLIElement>(null);
  const swipe = useSwipeDismiss(pillRef, onDismissRelays);
  // Model-switch pills have no sender avatar; they keep the corner count.
  const senderBadge = foldedCount > 0 && relay.kind !== "model-switch";
  return (
    <li ref={pillRef} data-phase={relay.phase} {...swipe.handlers}
      className={`event-toast-enter relay-toast pointer-events-auto relative max-w-full shrink-0 self-center touch-pan-x ${
        swipe.dragging ? "" : "transition-[top,opacity] duration-200 ease-out motion-reduce:transition-none"}`}
      style={swipe.offset ? { top: swipe.offset, opacity: Math.max(0.35, 1 + swipe.offset / 120) } : undefined}>
      {/* No side gutters: the +N rides the sender avatar and the X badge sits
          on the pill's own corner, so pills cluster as one group. The host
          already measures the available lane; do not squeeze its avatars
          with a second viewport-width cap. */}
      <div className="relative flex max-w-full">
      <button type="button" onClick={onOpen} title="Open event log"
        aria-label={foldedCount ? `Open event log: ${foldedCount} earlier live events` : "Open event log"}
        className="absolute inset-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300" />
      <RelayLane relay={relay} floating linkParties
        senderAdornment={senderBadge ? <SenderCountBadge count={foldedCount} /> : undefined} />
      {!senderBadge && <FoldedCount count={foldedCount} onOpen={onOpen} />}
      {/* 44px target centred on the corner badge. Hidden on coarse pointers
          (swipe instead) but still reachable by keyboard/screen readers. */}
      <button type="button" onClick={() => onDismiss(notification.id)} aria-label="Dismiss event" title="Dismiss notification (does not stop work)"
        className="relay-dismiss group absolute -right-4 -top-3.5 z-20 flex h-11 w-11 items-center justify-center rounded-full text-white focus-visible:outline-2 focus-visible:-outline-offset-[10px] focus-visible:outline-sky-300">
        <span className="relay-dismiss-badge flex h-5 w-5 items-center justify-center rounded-full shadow-[0_1px_3px_rgb(0_0_0/0.6)] transition-colors group-hover:bg-slate-800">
          <X className="h-3 w-3" strokeWidth={2.75} />
        </span>
      </button>
      <DecayClock notification={notification} hidden />
      </div>
    </li>
  );
}

/** One ticker item at its natural width; NotificationTicker measures it to
 * fit the row. Tapping opens the persistent event-log receipt;
 * hovering/focus cannot indefinitely pin a live notice on screen. */
export default function NotificationToast({ notification, onOpen, onDismiss, onDismissRelays, foldedCount = 0, slim = false }: ToastProps & { slim?: boolean }) {
  if (notification.relay) return <RelayToast notification={notification} onOpen={onOpen} onDismiss={onDismiss} onDismissRelays={onDismissRelays} foldedCount={foldedCount} />;
  const { Icon, color, label } = TONE[notification.tone];
  const headline = notification.title ?? notification.message;
  const detail = notification.title ? notification.message : undefined;
  return (
    <li data-has-action={notification.action ? "" : undefined} className={`event-toast-enter floating-glass-surface pointer-events-auto relative flex max-w-[min(100%,26rem)] sm:max-w-[min(100%,44rem)] shrink-0 items-center overflow-hidden rounded-xl border ${slim ? "max-h-(--strip-height)" : ""}`}>
      <button type="button" onClick={onOpen} title="Open event log"
        aria-label={foldedCount ? `Open event log: ${foldedCount} earlier live events` : undefined}
        className={`flex min-h-11 min-w-0 flex-1 items-center gap-2.5 ${slim ? "" : "py-2"} pl-3 pr-1 text-left hover:bg-white/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-300`}>
        <Icon aria-label={label} className={`h-4 w-4 shrink-0 ${color}`} />
        {/* Wrap rather than cut: the end of a notice ("…so this reply wasn't
            spoken") is often the part that matters. Phone: headline up to 3
            lines, detail up to 2. Desktop: the pill sits on the bar, so it is
            never taller than a two-line notice; it widens into the bar instead,
            and a titled notice runs title and detail together in two caption-size
            lines, no taller than its old title-over-detail layout. Slim (over a
            phone popup's title): two lines in all, the rest is in the log. */}
        <span className="min-w-0 flex-1 sm:line-clamp-2 sm:break-words sm:text-caption">
          <span className="flex items-center gap-1.5 sm:inline">
            <span className={`text-body font-medium text-white/90 max-sm:break-words ${!slim ? "max-sm:line-clamp-3" : detail ? "min-w-0 leading-[18px] max-sm:line-clamp-1" : "min-w-0 leading-[18px] max-sm:line-clamp-2"} ${detail ? "sm:text-caption" : ""}`}>{headline}</span>
            {notification.count > 1 && <span className="shrink-0 font-mono text-caption tabular-nums text-white/60 sm:ml-1.5">×{notification.count}</span>}
            {/* The strip's corner is its icon; the count reads after the title instead. */}
            {slim && foldedCount > 0 && <span aria-hidden="true" className="shrink-0 font-mono text-caption leading-[18px] tabular-nums text-white/90">+{foldedCount}</span>}
          </span>
          {detail && <span className={`text-caption text-white/60 ${slim ? "leading-4 max-sm:line-clamp-1" : "max-sm:line-clamp-2"} max-sm:break-words sm:ml-1.5`}><span aria-hidden="true" className="max-sm:hidden">· </span>{detail}</span>}
        </span>
      </button>
      {notification.action?.href ? (
        <Link href={notification.action.href}
          className="pointer-events-auto mr-1 inline-flex min-h-9 shrink-0 items-center rounded-lg bg-white/10 px-2.5 text-caption text-white/90 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-sky-300">
          {notification.action.label}
        </Link>
      ) : notification.action?.onClick ? (
        <button type="button" onClick={() => { notification.action?.onClick?.(); onDismiss(notification.id); }}
          className="pointer-events-auto mr-1 min-h-9 shrink-0 rounded-lg bg-white/10 px-2.5 text-caption text-white/90 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-sky-300">
          {notification.action.label}
        </button>
      ) : null}
      <button type="button" onClick={() => onDismiss(notification.id)} aria-label="Dismiss event"
        className="flex h-11 w-10 shrink-0 items-center justify-center text-white/50 hover:bg-white/5 hover:text-white/90 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-300">
        <X className="h-4 w-4" />
      </button>
      <DecayClock notification={notification} />
      {!slim && <FoldedCount count={foldedCount} />}
    </li>
  );
}
