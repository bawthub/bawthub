import { followedEndDistance } from "./followedEnd";
import type { ChatScrollGeometry } from "./scrollSnapshot";

/** One flick is many events. A trackpad or finger sends them a frame apart, but while a
 *  page is busy drawing the reply some are merged: over 200ms apart on a slow device. */
const SAME_FLICK_GAP_MS = 300;
/** Longer than a flick coasts. Past it, they are scrolling down the reply to read it. */
const LONGEST_FLICK_MS = 1_500;

/** The followed end as a downward gesture found it (TASK-4800). The reply can grow
 * while the flick is on its way there, so getting that far is getting to the bottom.
 * Only remembers: the scroll controller decides whose gesture it is.
 */
export class GestureEnd {
  private top: number | null = null;
  private startedAt = 0;
  private lastAt = 0;

  /** Each gesture event. The rest of a flick keeps the end its first event found, and
   *  while following, the end that was reached stays, so its tail can't lock again.
   *  Going up, or a queue below, forgets it. `now` is when they moved (the event's own
   *  time): a busy page handles it much later, and that must not split the flick. */
  note(geometry: ChatScrollGeometry | null, direction: number, following: boolean, now = performance.now()): void {
    const sameFlick = now - this.lastAt <= SAME_FLICK_GAP_MS && now - this.startedAt <= LONGEST_FLICK_MS;
    this.lastAt = now;
    if (direction <= 0 || !geometry || geometry.queueBelow) this.top = null;
    else if (this.top === null || !(following || sameFlick)) {
      this.top = geometry.scrollTop + followedEndDistance(geometry);
      this.startedAt = now;
    }
  }

  reached({ scrollTop, queueBelow }: ChatScrollGeometry, threshold: number): boolean {
    return this.top !== null && !queueBelow && scrollTop > this.top - threshold;
  }

  forget(): void {
    this.top = null;
  }
}
