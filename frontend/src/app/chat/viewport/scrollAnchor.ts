/**
 * Structure-agnostic scroll anchoring for the chat transcript.
 *
 * THE SHIFT (TASK-280): position-holding used to be a per-virtual-row geometry
 * predicate fed to the virtualizer (`shouldAdjustScrollPositionOnItemSizeChange`
 * → lockedScrollCompensation). That predicate could only reason about a row's
 * pre-resize `start`/`end`, so it was correct ONLY under the assumption "a
 * streaming turn is exactly one row that grows at its bottom." Every renderer
 * change that broke that assumption (interleaved AssistantTurn, tool-density
 * controls, tool-card expansion mid-row) surfaced as a scroll bug — the
 * recurring "the lock stopped working" reports.
 *
 * This replaces row-geometry reasoning with a real measured DOM pixel. The
 * scroll controller (useChatScrollLock) captures the top-most visible row and
 * its offset from the viewport top, then on every content resize restores
 * scrollTop so that pixel stays put. TASK-968: a row top alone does NOT hold
 * text when reasoning/tools appear inside it. Prefer a stable content block
 * (including the non-virtual live tail), with explicit identity transfer to its
 * committed replacement. Rows remain the legacy fallback. See SCROLL_LOCK.md.
 *
 * NOT CSS overflow-anchor: iOS Safari has no scroll anchoring, and the spec
 * excludes absolutely-positioned elements (every virtual row) from anchor
 * candidacy. Measuring real rects works on every browser.
 *
 * Rows are anchored by `data-msg-key` — the same identity the
 * virtualizer's getItemKey uses — falling back to `data-msg-id`, rather than
 * the array index (which shifts when older history is prepended). TASK-576:
 * `data-msg-id` alone is the message id, which changes when the live bubble
 * becomes the committed reply; anchoring on it let the anchor die mid-hold and the
 * controller silently re-based at the shifted position.
 */

import { captureContentAnchor, captureToolCardAnchor, contentAnchorTop, type ContentAnchor } from "./contentAnchor";

export interface ScrollAnchor {
  content?: ContentAnchor;
  /** The queued message the reader opened. Its arrow, the content held, goes when
   *  its turn comes: its own row in the transcript holds then, not the row above,
   *  whose reply gets its last lines at that moment (TASK-5038). */
  opened?: RowTop;
  /** `data-msg-id` of the anchored row. */
  msgId: string;
  /** Pixel offset of that row's top from the scroll container's top edge at
   *  capture time. Normally >= 0 (the first row not clipped by the top fold);
   *  may be slightly negative for a partially-clipped fallback row. */
  offset: number;
}

/** A row's top edge in viewport coordinates, paired with its message id.
 *  Pure shape so the selection/delta logic is unit-testable without a DOM. */
export interface RowTop {
  msgId: string;
  top: number;
}

const ROW_SELECTOR = "[data-msg-id]";
const queuedRowSelector = "[data-held-sends] > [data-msg-id]";

/**
 * Pure core: choose the row to anchor to.
 *
 * Rule: the first row (in DOM/scroll order) whose top edge is at or below the
 * container's top edge — i.e. the first row NOT clipped by the top fold. This
 * row is fully visible, so holding its top fixed keeps what the reader is
 * looking at stable, and growth inside the clipped row above it (which moves
 * this row's top) is compensated. Falls back to the lowest row above the fold
 * when every row sits above the container top (degenerate / very short list).
 */
export function pickAnchorRow(rows: RowTop[], containerTop: number, containerBottom = Infinity): ScrollAnchor | null {
  let fallback: ScrollAnchor | null = null;
  for (const row of rows) {
    const offset = row.top - containerTop;
    if (row.top >= containerBottom) break;
    if (offset >= -0.5) {
      return { msgId: row.msgId, offset };
    }
    fallback = { msgId: row.msgId, offset };
  }
  return fallback;
}

/**
 * Pure core: the scrollTop delta needed to return the anchored row to its
 * captured offset. `currentTop` is the anchor row's current top in the same
 * coordinate space as `containerTop`. Returns 0 when the row is gone (caller
 * should re-capture instead of restoring).
 */
export function anchorDelta(
  currentTop: number | null,
  containerTop: number,
  anchor: ScrollAnchor,
): number {
  if (currentTop === null) return 0;
  return (currentTop - containerTop) - anchor.offset;
}

/** CSS.escape with a conservative fallback for attribute-selector safety. */
function escapeAttr(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

/** Anchor lookup matches the stable key OR the raw id — rows captured before
 *  a key existed (or by older code) still resolve. */
function rowSelectorFor(key: string): string {
  const esc = escapeAttr(key);
  return `[data-msg-key="${esc}"], [data-msg-id="${esc}"]`;
}

function readRowTops(container: HTMLElement): RowTop[] {
  const rows: RowTop[] = [];
  const els = container.querySelectorAll<HTMLElement>(ROW_SELECTOR);
  for (const el of els) {
    // Prefer the row key (survives the live→committed swap at turn end);
    // fall back to the message id.
    const msgId = el.dataset.msgKey || el.dataset.msgId;
    if (!msgId) continue;
    rows.push({ msgId, top: el.getBoundingClientRect().top });
  }
  return rows;
}

/** DOM wrapper: capture the current anchor from a live scroll container. */
export function captureScrollAnchor(container: HTMLElement, preferred?: HTMLElement): ScrollAnchor | null {
  const containerTop = container.getBoundingClientRect().top;
  const row = pickAnchorRow(readRowTops(container), containerTop, containerTop + container.clientHeight);
  const content = preferred?.matches(".tool-card")
    ? captureToolCardAnchor(container, preferred) : captureContentAnchor(container, preferred);
  if (!content) return row;
  const opened = preferred?.closest<HTMLElement>(queuedRowSelector);
  return { msgId: row?.msgId ?? "", offset: row?.offset ?? 0, content,
    ...(opened && { opened: { msgId: opened.dataset.msgId!, top: opened.getBoundingClientRect().top - containerTop } }) };
}

/** The opened message's own row, once it has left the queue for one. Sent into the
 *  running reply or cancelled, it has none (only transcript rows carry a key). */
function openedRowTop(container: HTMLElement, { opened }: ScrollAnchor): number | null {
  const row = opened && container.querySelector<HTMLElement>(`[data-msg-key][data-msg-id="${escapeAttr(opened.msgId)}"]`);
  return row ? row.getBoundingClientRect().top : null;
}

/** DOM wrapper: how far scrollTop must move to restore `anchor`. 0 if the row
 *  is no longer present (caller re-captures). */
export function measureAnchorDelta(container: HTMLElement, anchor: ScrollAnchor): number {
  if (anchor.content) {
    const top = contentAnchorTop(container, anchor.content);
    if (top !== null) return top - container.getBoundingClientRect().top - anchor.content.offset;
  }
  const openedTop = openedRowTop(container, anchor);
  if (openedTop !== null) return openedTop - container.getBoundingClientRect().top - anchor.opened!.top;
  const row = container.querySelector<HTMLElement>(rowSelectorFor(anchor.msgId));
  const currentTop = row ? row.getBoundingClientRect().top : null;
  return anchorDelta(currentTop, container.getBoundingClientRect().top, anchor);
}

/** Hold the same message `by` pixels further down the screen. */
export function moveAnchor(anchor: ScrollAnchor, by: number): void {
  anchor.offset += by;
  if (anchor.content) anchor.content.offset += by;
  if (anchor.opened) anchor.opened.top += by;
}

/** After a hold: note where the row sits now, so if the content block goes (a
 *  cancelled message, TASK-4283) the row holds from here, not from where it was
 *  at capture. */
export function refreshRowFallback(container: HTMLElement, anchor: ScrollAnchor): void {
  if (!anchor.content || Math.abs(measureAnchorDelta(container, anchor)) > 1) return;
  if (contentAnchorTop(container, anchor.content) === null) return;
  const row = container.querySelector<HTMLElement>(rowSelectorFor(anchor.msgId));
  if (row) anchor.offset = row.getBoundingClientRect().top - container.getBoundingClientRect().top;
  const opened = anchor.opened && anchor.content.root.closest<HTMLElement>(queuedRowSelector);
  if (opened) anchor.opened!.top = opened.getBoundingClientRect().top - container.getBoundingClientRect().top;
}

/** Row-only anchor (no content block). Follow-room accounting needs one fixed
 *  coordinate basis across captures; content anchors can fall back to the row
 *  offset mid-hold, which would read as a phantom shift. */
export function captureRowAnchor(container: HTMLElement): ScrollAnchor | null {
  const containerTop = container.getBoundingClientRect().top;
  return pickAnchorRow(readRowTops(container), containerTop, containerTop + container.clientHeight);
}

/** The anchored row's top in scroll-content coordinates (independent of
 *  scrollTop), or null when the row is gone. */
export function rowAnchorContentTop(container: HTMLElement, anchor: ScrollAnchor): number | null {
  const row = container.querySelector<HTMLElement>(rowSelectorFor(anchor.msgId));
  if (!row) return null;
  return row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
}

/** DOM wrapper: is the anchored row still in the DOM? */
export function anchorRowPresent(container: HTMLElement, anchor: ScrollAnchor): boolean {
  return (anchor.content && contentAnchorTop(container, anchor.content) !== null)
    || openedRowTop(container, anchor) !== null
    || !!container.querySelector(rowSelectorFor(anchor.msgId));
}

/** TASK-4824: where the messages queued below the held one sit now, for the
 *  moment it leaves the queue. Empty when the reader isn't held by a queued row. */
export function queuedRowsAfter(container: HTMLElement, anchor: ScrollAnchor | null): ScrollAnchor[] {
  const rows = [...container.querySelectorAll<HTMLElement>(queuedRowSelector)];
  const at = rows.findIndex((row) => row.dataset.msgId === anchor?.msgId);
  const top = container.getBoundingClientRect().top;
  return at < 0 ? [] : rows.slice(at + 1).map((row) => ({ msgId: row.dataset.msgId!, offset: row.getBoundingClientRect().top - top }));
}

/** The held message left the queue. One that starts its own turn stays where it
 *  waited, and still holds the page. One that went into the reply above, or was
 *  cancelled, must not take the reader along: the next queued row holds instead. */
export function anchorAfterQueueChange(container: HTMLElement, anchor: ScrollAnchor, after: ScrollAnchor[]): ScrollAnchor {
  const queued = new Set([...container.querySelectorAll<HTMLElement>(queuedRowSelector)].map((row) => row.dataset.msgId));
  if (queued.has(anchor.msgId)) return anchor;
  const next = after.find((row) => queued.has(row.msgId));
  if (!next) return anchor;
  const stayed = anchorRowPresent(container, anchor)
    && Math.abs(measureAnchorDelta(container, anchor)) <= Math.abs(measureAnchorDelta(container, next));
  return stayed ? anchor : next;
}
