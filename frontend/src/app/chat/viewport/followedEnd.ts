import type { ChatScrollGeometry } from "./scrollSnapshot";
import { anchorRowPresent, type ScrollAnchor } from "./scrollAnchor";
import { showsContentEnd } from "./contentFloor";

/**
 * TASK-4824: messages queued for the next turn sit below the running reply and
 * never take its place. The followed end is the reply plus the short strip of
 * queue under it: the first messages, folded, and "Show N more". The messages
 * that button opens (`data-queue-extra`) are always past the end. A strip made
 * tall by an attachment or an opened message is shown up to `stripLimit`.
 */
const STRIP_MIN_PX = 320;
const REPLY_MIN_PX = 96;

/** Past the followed end by more than this is reading the queue, not rounding. */
export const PAST_END_PX = 2;

/** The most of the pane the strip may take while following. */
export function stripLimit(clientHeight: number): number {
  return Math.max(clientHeight / 2, Math.min(clientHeight - REPLY_MIN_PX, STRIP_MIN_PX));
}

/** Queue left below the followed end: the strip's overflow and all that is opened under it. */
export function queueBelowFollowedEnd(strip: number, extra: number, scrollHeight: number, clientHeight: number): number {
  const below = Math.max(0, strip - stripLimit(clientHeight)) + extra;
  return Math.max(0, Math.min(below, scrollHeight - clientHeight));
}

/** From the end of the reply to the end of the strip, and what is opened below it.
 *  A message whose turn has begun (`data-queue-starting`) still waits until its
 *  reply shows something. TASK-4423: one that failed waits for the reader, not the
 *  bot, so only what is queued below it counts, and following shows its Retry whole. */
function queueHeights(el: HTMLElement): { strip: number; extra: number } {
  const held = el.querySelector<HTMLElement>("[data-queue-below-reply]");
  const starting = el.querySelector<HTMLElement>("[data-queue-starting]");
  const list = held ?? starting?.parentElement;
  if (!list) return { strip: 0, extra: 0 };
  const end = list.getBoundingClientRect().bottom;
  const rows = held ? [...held.children] : [];
  const firstExtra = rows.findIndex((row) => row.hasAttribute("data-queue-extra"));
  const strip = firstExtra < 0 ? rows : rows.slice(0, firstExtra);
  const stripEnd = firstExtra > 0 ? strip.at(-1)!.getBoundingClientRect().bottom : end;
  const extra = end - stripEnd;
  const failed = strip.findLast((row) => row.querySelector("[data-send-failed]"));
  if (failed) return { strip: stripEnd - failed.getBoundingClientRect().bottom, extra };
  let reply = starting?.nextElementSibling;
  while (reply && !reply.querySelector("[data-scroll-anchor]")) reply = reply.nextElementSibling;
  const waitsFrom = starting && !reply
    // The row's own box ends with the gap to the next one.
    ? starting.previousElementSibling?.lastElementChild?.getBoundingClientRect().bottom ?? starting.getBoundingClientRect().top
    : held && (held.previousElementSibling?.getBoundingClientRect().bottom ?? held.getBoundingClientRect().top);
  return { strip: waitsFrom == null ? 0 : stripEnd - waitsFrom, extra };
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
  const { strip, extra } = queueHeights(el);
  const { scrollTop, scrollHeight, clientHeight } = el;
  const queueBelow = queueBelowFollowedEnd(strip, extra, scrollHeight, clientHeight);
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

/** Where a following pane rests: the true bottom, or above a tall queue's
 *  overflow. TASK-3775: that includes the dock's clearance, so the dock never
 *  covers the last footer. */
export function followScrollTop(el: HTMLElement): number {
  return followedEndDistance({ ...readScrollGeometry(el), scrollTop: 0 });
}

export function isPastFollowedEnd(geometry: ChatScrollGeometry): boolean {
  return !!geometry.queueBelow && followedEndDistance(geometry) < -PAST_END_PX;
}

/** A queue that goes can end the page around a reader who was still in it, short
 *  of its foot: flicking down to it, or on a message that went with it. They are
 *  at the end now, with no scroll of theirs left to say so. Ask as it goes: the
 *  running reply grows past them within a frame or two (TASK-4800).
 *  Right at its foot they were at the end already, however tall the reply that took
 *  its place first shows: a few lines can arrive in one paint (TASK-4929). Any
 *  higher, they may be reading a message that stays. */
export function queueWentAround(el: HTMLElement, last: ChatScrollGeometry | null, anchor: ScrollAnchor | null, flickingDown: boolean, threshold: number): boolean {
  if (!last || !isPastFollowedEnd(last) || readScrollGeometry(el).queueBelow) return false;
  if (last.scrollHeight - last.clientHeight - last.scrollTop <= PAST_END_PX) return true;
  return (flickingDown || !anchor || !anchorRowPresent(el, anchor)) && showsContentEnd(el, threshold);
}

/** At the followed end, within `threshold` above it. The bottom of a queue that
 *  runs past it is not: that reader is parked there, never pulled back. */
export function isAtFollowedEnd(geometry: ChatScrollGeometry, threshold: number): boolean {
  return followedEndDistance(geometry) < threshold && !isPastFollowedEnd(geometry);
}

/** TASK-4283: a waiting message the reader opened and scrolled to. It is what they
 *  are reading, not the end of the reply still in view above it: that reply grows
 *  and would push it away. `share` is how far down the pane its arrow may be. */
export function openedMessageInView(el: HTMLElement, share = 2 / 3): HTMLElement | undefined {
  const { top } = el.getBoundingClientRect();
  return [...el.querySelectorAll<HTMLElement>('[data-held-sends] [data-queued-fold-button][aria-expanded="true"]')].find((arrow) => {
    const offset = arrow.getBoundingClientRect().top - top;
    return offset >= 0 && offset < el.clientHeight * share;
  });
}

/** Reading the queue, not history: past the followed end, or at an opened message. */
export function readsQueue(el: HTMLElement): boolean {
  return isPastFollowedEnd(readScrollGeometry(el)) || !!openedMessageInView(el);
}

/** The queued message a reader past the followed end holds still by, so the reply
 *  growing above it never moves the queue. */
export function queuedRowInView(el: HTMLElement): HTMLElement | undefined {
  if (!isPastFollowedEnd(readScrollGeometry(el))) return undefined;
  const { top } = el.getBoundingClientRect();
  return [...el.querySelectorAll<HTMLElement>("[data-held-sends] > [data-msg-id]")].find((row) => {
    const offset = row.getBoundingClientRect().top - top;
    return offset >= 0 && offset < el.clientHeight;
  });
}
