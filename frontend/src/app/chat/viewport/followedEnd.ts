import type { ChatScrollGeometry } from "./useChatScrollLock";

/**
 * TASK-4269: messages queued for the next turn sit below the running reply.
 * Following the very bottom put a tall queue on screen and the reply above it,
 * out of view. The followed end is the reply plus at most this much queue.
 */
const QUEUE_PEEK_VIEWPORT_FRACTION = 1 / 3;

/** Past the followed end by more than this is reading the queue, not rounding. */
const PAST_END_PX = 2;

/** Queue left below the followed end. */
export function queueBelowFollowedEnd(queueHeight: number, scrollHeight: number, clientHeight: number): number {
  const below = queueHeight - clientHeight * QUEUE_PEEK_VIEWPORT_FRACTION;
  return Math.max(0, Math.min(below, scrollHeight - clientHeight));
}

/** From the end of the reply to the end of the queue. A message whose turn has
 *  begun (`data-queue-starting`) still waits until its reply shows something.
 *  TASK-4423: one that failed waits for the reader, not the bot, so only what is
 *  queued below it counts, and following shows its Retry whole. */
function queueHeight(el: HTMLElement): number {
  const held = el.querySelector<HTMLElement>("[data-queue-below-reply]");
  const failed = held && [...held.children].findLast((row) => row.querySelector("[data-send-failed]"));
  if (failed) return held.getBoundingClientRect().bottom - failed.getBoundingClientRect().bottom;
  const starting = el.querySelector<HTMLElement>("[data-queue-starting]");
  const end = held ?? starting?.parentElement;
  if (!end) return 0;
  let reply = starting?.nextElementSibling;
  while (reply && !reply.querySelector("[data-scroll-anchor]")) reply = reply.nextElementSibling;
  const waitsFrom = starting && !reply
    // The row's own box ends with the gap to the next one.
    ? starting.previousElementSibling?.lastElementChild?.getBoundingClientRect().bottom ?? starting.getBoundingClientRect().top
    : held && (held.previousElementSibling?.getBoundingClientRect().bottom ?? held.getBoundingClientRect().top);
  return waitsFrom == null ? 0 : end.getBoundingClientRect().bottom - waitsFrom;
}

/** Room under the last message for the row docked there, while following. */
const followingClearance = new WeakMap<HTMLElement, number>();

/** Room the navigation bar adds under the last message (globals.css), past what
 *  the changed-files dock had there. The bar is only up while the reader is away
 *  from the end, so the end can't include it: each step down would then follow,
 *  drop the bar, land past the end, lock and bring the bar back, with the page
 *  jumping every time. The dock comes back with following, so its room counts. */
function navigatorClearance(el: HTMLElement): number {
  const clearance = Math.max(0, -parseFloat(getComputedStyle(el).marginBottom) || 0);
  if (el.closest(".chat-history-pane")?.querySelector("[data-chat-navigator]")) {
    return Math.max(0, clearance - (followingClearance.get(el) ?? 0));
  }
  followingClearance.set(el, clearance);
  return 0;
}

export function readScrollGeometry(el: HTMLElement): ChatScrollGeometry {
  const { scrollTop, scrollHeight, clientHeight } = el;
  const queueBelow = queueBelowFollowedEnd(queueHeight(el), scrollHeight, clientHeight);
  // Read on every pass, queue or not: this is also what records a follower's own
  // room, before the bar takes its place (TASK-4483).
  const clearance = navigatorClearance(el);
  return { scrollTop, scrollHeight, clientHeight, queueBelow: queueBelow && queueBelow + clearance };
}

/** Resting where a follower would, once the bar's room is gone. */
export function isRestingAtFollowedEnd(el: HTMLElement): boolean {
  const geometry = readScrollGeometry(el);
  return Math.abs(followedEndDistance(geometry) - (geometry.queueBelow ? 0 : navigatorClearance(el))) <= PAST_END_PX;
}

/** Signed distance to the followed end: negative is past it, in the queue. */
export function followedEndDistance({ scrollHeight, scrollTop, clientHeight, queueBelow = 0 }: ChatScrollGeometry): number {
  return scrollHeight - clientHeight - queueBelow - scrollTop;
}

export function isPastFollowedEnd(geometry: ChatScrollGeometry): boolean {
  return !!geometry.queueBelow && followedEndDistance(geometry) < -PAST_END_PX;
}

/** Scrolled past the followed end, all the way down. */
export function isAtQueueFoot(geometry: ChatScrollGeometry, threshold: number): boolean {
  return isPastFollowedEnd(geometry) && followedEndDistance({ ...geometry, queueBelow: 0 }) < threshold;
}

/** At the followed end, within `threshold` above it. The bottom of a queue that
 *  runs past it is not: that reader is parked there, never pulled back. */
export function isAtFollowedEnd(geometry: ChatScrollGeometry, threshold: number): boolean {
  return followedEndDistance(geometry) < threshold && !isPastFollowedEnd(geometry);
}

/** TASK-4283: a waiting message the reader opened and scrolled to. It shows more
 *  than following ever would, so it is what they are reading, not the end of the
 *  reply still in view above it: that reply grows and would push it away. */
export function openedMessageInView(el: HTMLElement): HTMLElement | undefined {
  const { top } = el.getBoundingClientRect();
  return [...el.querySelectorAll<HTMLElement>('[data-held-sends] [data-queued-fold-button][aria-expanded="true"]')].find((arrow) => {
    const offset = arrow.getBoundingClientRect().top - top;
    return offset >= 0 && offset < el.clientHeight * (1 - QUEUE_PEEK_VIEWPORT_FRACTION);
  });
}
