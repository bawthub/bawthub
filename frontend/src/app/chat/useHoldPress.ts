"use client";

/**
 * Press-and-hold for a composer button (TASK-2783, extracted from the "+"
 * button). A short tap clicks; a hold calls onHold while the finger is still
 * down and suppresses the click that follows. Touch is handled natively so the
 * browser's text selection and compatibility click can be cancelled.
 */
import React, { useLayoutEffect, useRef } from "react";

export const HOLD_MS = 500;
const MOVE_CANCEL_PX = 10;

export function useHoldPress<T extends HTMLElement>({
  blocked,
  onHold,
}: {
  blocked: boolean;
  /** Left out: a hold is a slow tap, and releasing it clicks. */
  onHold?: () => void;
}) {
  const ref = useRef<T>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressStart = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const blockedRef = useRef(blocked);
  const onHoldRef = useRef(onHold);
  useLayoutEffect(() => { onHoldRef.current = onHold; }, [onHold]);

  const cancelHold = () => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    pressStart.current = null;
  };

  useLayoutEffect(() => {
    blockedRef.current = blocked;
    if (blocked) cancelHold();
  }, [blocked]);

  useLayoutEffect(() => {
    const button = ref.current;
    if (!button) return;
    let touchStart: { x: number; y: number } | null = null;
    let moved = false;
    // React's delegated touch listeners are passive. Cancel the native gesture
    // here, before Android can select nearby text even outside this button.
    const onTouchStart = (event: TouchEvent) => {
      if (blockedRef.current || event.touches.length !== 1) {
        touchStart = null;
        cancelHold();
        return;
      }
      event.preventDefault();
      const touch = event.touches[0];
      touchStart = { x: touch.clientX, y: touch.clientY };
      moved = false;
    };
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (touchStart && touch && Math.hypot(
        touch.clientX - touchStart.x, touch.clientY - touchStart.y,
      ) > MOVE_CANCEL_PX) {
        moved = true;
        cancelHold();
      }
    };
    const onTouchEnd = (event: TouchEvent) => {
      // touchstart cancellation suppresses the browser's compatibility click.
      // Restore short-tap activation only; a hold must never activate.
      if (touchStart) {
        event.preventDefault();
        if (!blockedRef.current && !moved && !held.current) button.click();
      }
      touchStart = null;
      held.current = false;
    };
    const onTouchCancel = () => { touchStart = null; held.current = false; cancelHold(); };
    button.addEventListener("touchstart", onTouchStart, { passive: false });
    button.addEventListener("touchmove", onTouchMove, { passive: true });
    button.addEventListener("touchend", onTouchEnd, { passive: false });
    button.addEventListener("touchcancel", onTouchCancel);
    return () => {
      button.removeEventListener("touchstart", onTouchStart);
      button.removeEventListener("touchmove", onTouchMove);
      button.removeEventListener("touchend", onTouchEnd);
      button.removeEventListener("touchcancel", onTouchCancel);
      if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    };
  }, []);

  return {
    ref,
    isBlocked: () => blockedRef.current,
    /** True while a press is in progress or just turned into a hold. */
    isPressing: () => pressStart.current !== null || held.current,
    /** Call first in onClick: true means this click ended a hold; skip it. */
    consumeHold: (event: React.MouseEvent) => {
      if (!held.current) return false;
      event.preventDefault();
      held.current = false;
      return true;
    },
    handlers: {
      onPointerDown: (event: React.PointerEvent) => {
        if (blockedRef.current) return;
        if (event.button !== 0) {
          held.current = false;
          return;
        }
        cancelHold();
        held.current = false;
        pressStart.current = { x: event.clientX, y: event.clientY };
        if (!onHoldRef.current) return;
        holdTimer.current = setTimeout(() => {
          holdTimer.current = null;
          held.current = true;
          try { navigator.vibrate?.(10); } catch { /* Unsupported devices stay silent. */ }
          // Show the action WHILE the finger is down: iOS may cancel pointerup
          // on a hold, and a delayed action has no user activation.
          onHoldRef.current?.();
        }, HOLD_MS);
      },
      onPointerMove: (event: React.PointerEvent) => {
        if (pressStart.current && Math.hypot(
          event.clientX - pressStart.current.x,
          event.clientY - pressStart.current.y,
        ) > MOVE_CANCEL_PX) cancelHold();
      },
      onPointerUp: cancelHold,
      onPointerCancel: cancelHold,
      onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
    },
  };
}
