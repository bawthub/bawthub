// Touch press-and-hold for avatar surfaces that also scroll (TASK-1540).
//
// The bot bar's rail and the board's fleet strip both put a tappable bot inside
// a scroller, and on both a hold opens the bot's action card. The conflict is
// the same: a finger that is panning must not open the card, and the click the
// browser sends after a hold must not also act as a tap. This gesture owns that
// rule once:
//   - arm on a touch or pen pointerdown (a mouse has right-click instead);
//   - fire after `delayMs` if the finger stayed within `moveTolerancePx`;
//   - cancel on movement past the tolerance, release, or pointercancel (the
//     browser took the pan);
//   - after a hold, swallow the next click (`consumeClick`).
// It is framework-free so the timing rules are unit-testable; `useLongPress`
// binds one to a component.

import { useEffect, useState } from "react";

export const LONG_PRESS_DELAY_MS = 500;
/** Movement that turns a hold into a pan. Matches the rail's original threshold. */
export const LONG_PRESS_MOVE_TOLERANCE_PX = 8;

/** The pointer-event fields the gesture reads (a React or DOM PointerEvent). */
export interface LongPressPointer {
  pointerId: number;
  pointerType: string;
  button: number;
  clientX: number;
  clientY: number;
  currentTarget: EventTarget | null;
}

export type LongPressHandler = (target: HTMLElement) => void;

export class LongPressGesture {
  private handler: LongPressHandler;
  private readonly delayMs: number;
  private readonly tolerance: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pointerId: number | null = null;
  private target: HTMLElement | null = null;
  private startX = 0;
  private startY = 0;
  private didFire = false;

  constructor(
    handler: LongPressHandler,
    { delayMs = LONG_PRESS_DELAY_MS, moveTolerancePx = LONG_PRESS_MOVE_TOLERANCE_PX } = {},
  ) {
    this.handler = handler;
    this.delayMs = delayMs;
    this.tolerance = moveTolerancePx;
  }

  /** Swap the callback (the hook keeps it current across renders). */
  setHandler(handler: LongPressHandler): void {
    this.handler = handler;
  }

  /** A touch is down and either pending or already fired. */
  get active(): boolean {
    return this.pointerId !== null;
  }

  /** The hold fired during the current or most recent press. */
  get fired(): boolean {
    return this.didFire;
  }

  /** Arm on a primary touch/pen press. Returns whether it armed. */
  down(e: LongPressPointer): boolean {
    this.clearTimer();
    this.didFire = false;
    this.pointerId = null;
    if (e.button !== 0 || e.pointerType === "mouse") return false;
    // React's currentTarget is the element the handler sits on; it's gone by
    // the time the timer fires, so keep it now.
    const target = e.currentTarget as HTMLElement | null;
    if (!target) return false;
    this.pointerId = e.pointerId;
    this.startX = e.clientX;
    this.startY = e.clientY;
    this.target = target;
    this.timer = setTimeout(() => this.fire(), this.delayMs);
    return true;
  }

  /**
   * A `contextmenu` event arrived. Android raises one for a touch hold, before
   * or after our own timer: a pending hold fires now. Returns whether the event
   * belongs to a touch press, so the caller doesn't treat it as a right-click.
   */
  contextMenu(): boolean {
    if (this.timer) this.fire();
    return this.active || this.didFire;
  }

  private fire(): void {
    this.clearTimer();
    this.didFire = true;
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      try { navigator.vibrate?.(10); } catch { /* haptics are optional */ }
    }
    if (this.target) this.handler(this.target);
  }

  /** A pending hold becomes a pan once the finger moves past the tolerance. */
  move(e: LongPressPointer): void {
    if (e.pointerId !== this.pointerId || !this.timer) return;
    if (Math.hypot(e.clientX - this.startX, e.clientY - this.startY) >= this.tolerance) {
      this.clearTimer();
    }
  }

  /** Release. Returns whether the hold fired, so the caller skips its tap. */
  up(e: Pick<LongPressPointer, "pointerId">): boolean {
    if (e.pointerId !== this.pointerId) return false;
    this.clearTimer();
    this.pointerId = null;
    return this.didFire;
  }

  /** pointercancel (the browser started a pan) or unmount. */
  cancel(): void {
    this.clearTimer();
    this.pointerId = null;
  }

  /**
   * True once for the click that follows a fired hold, so the caller drops it.
   * Clears the flag: the next ordinary click is a normal tap.
   */
  consumeClick(): boolean {
    if (!this.didFire) return false;
    this.didFire = false;
    return true;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** One gesture per component, calling the latest `onLongPress`. */
export function useLongPress(
  onLongPress: LongPressHandler,
  options?: { delayMs?: number; moveTolerancePx?: number },
): LongPressGesture {
  const [gesture] = useState(() => new LongPressGesture(onLongPress, options));
  useEffect(() => { gesture.setHandler(onLongPress); }, [gesture, onLongPress]);
  useEffect(() => () => gesture.cancel(), [gesture]);
  return gesture;
}
