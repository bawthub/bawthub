// Desktop hover timing for a bot-bar rail item and its action card.
//
// Hovering a rail avatar opens its card beside the rail after a short delay;
// leaving the avatar or the card closes it after a grace period. The same card
// also opens from an external anchor (right-click on a Home tile, a task-card
// bot badge, a board fleet card). That card is portalled but stays a React
// child of the rail item, so React delivers the rail item's mouseenter/leave
// when the pointer enters or leaves the card. For an anchored card those
// events must not re-anchor it to the rail or close it (TASK-1591); it closes
// on an outside pointerdown, Escape or scroll instead.

import { useEffect, useState } from "react";

export const RAIL_HOVER_OPEN_MS = 300;
export const RAIL_LEAVE_CLOSE_MS = 250;
export const CARD_LEAVE_CLOSE_MS = 150;

export interface RailHoverHost {
  /** Position the card beside the rail item and show it. */
  openAtRail(): void;
  close(): void;
}

type Timer = ReturnType<typeof setTimeout>;

export class RailHover {
  private openTimer: Timer | null = null;
  private closeTimer: Timer | null = null;
  /** Coarse pointer: no hover cards at all. */
  private touch = false;
  /** The card is open at an external anchor (not beside the rail). */
  private anchoredOpen = false;

  constructor(private host: RailHoverHost) {}

  setHost(host: RailHoverHost): void {
    this.host = host;
  }

  setTouch(touch: boolean): void {
    this.touch = touch;
  }

  setAnchoredOpen(open: boolean): void {
    this.anchoredOpen = open;
  }

  itemEnter(): void {
    if (this.touch || this.anchoredOpen) return;
    this.clearClose();
    this.clearOpen();
    this.openTimer = setTimeout(() => {
      this.openTimer = null;
      if (this.anchoredOpen) return;
      this.host.openAtRail();
    }, RAIL_HOVER_OPEN_MS);
  }

  itemLeave(): void {
    this.clearOpen();
    if (this.anchoredOpen) return;
    this.scheduleClose(RAIL_LEAVE_CLOSE_MS);
  }

  cardEnter(): void {
    this.clearClose();
  }

  cardLeave(): void {
    if (this.anchoredOpen) return;
    this.scheduleClose(CARD_LEAVE_CLOSE_MS);
  }

  /** Drop pending open/close timers (an anchored open, or unmount). */
  cancel(): void {
    this.clearOpen();
    this.clearClose();
  }

  private scheduleClose(ms: number): void {
    this.clearClose();
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      this.host.close();
    }, ms);
  }

  private clearOpen(): void {
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = null;
  }

  private clearClose(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = null;
  }
}

/** One RailHover per rail item; the latest callbacks, cancelled on unmount. */
export function useRailHover(host: RailHoverHost): RailHover {
  const [hover] = useState(() => new RailHover(host));
  useEffect(() => { hover.setHost(host); }, [hover, host]);
  useEffect(() => () => hover.cancel(), [hover]);
  return hover;
}
