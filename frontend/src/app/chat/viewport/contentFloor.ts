/**
 * The transcript's single height floor (`min-height` on the scroll content).
 * Both scroll modes write it here; useChatScrollLock decides which policy
 * applies:
 *   - locked:    requiredScrollFloor — room the reader's anchor needs.
 *   - following: follow room (TASK-1101) — hold a live tool's collapse, then
 *                fill through growth or gently settle after tool quiet (TASK-1211).
 * Measure natural content, never the floored wrapper (SCROLL_LOCK.md).
 */

import { anchorRowPresent, captureRowAnchor, measureAnchorDelta, rowAnchorContentTop, type ScrollAnchor } from "./scrollAnchor";
import { followRoomFloor } from "./scrollGeometry";
import { releaseStreamingHeight } from "../StreamingHeightLock";

/** Required on `[data-chat-natural-content]`. Rows are spaced by bottom margins
 * and the last child is an empty end sentinel, so the final row's margin
 * collapses through it. Without containment that margin escapes an unfloored
 * wrapper but not a floored (`min-height`) one: room creation dropped the
 * transcript by the margin and landing popped it back up. Contained, the
 * natural height includes it and the floor never changes resting geometry. */
export const NATURAL_CONTENT_STYLE = { display: "flow-root" } as const;

function floorElement(container: HTMLElement): HTMLElement | null {
  return container.firstElementChild as HTMLElement | null;
}

/** Bottom edge of the natural transcript in scroll-content coordinates. */
export function naturalContentBottom(container: HTMLElement): number | null {
  const natural = container.querySelector<HTMLElement>("[data-chat-natural-content]");
  return natural ? natural.offsetTop + natural.offsetHeight : null;
}

/** The part of the pane left for content at the end of the scroll range. The
 *  pane's own padding is already in that range: counting it as missing content
 *  gave a reader who scrolled to the end more room to scroll into, every step. */
export function contentViewportHeight(container: HTMLElement): number {
  const { paddingTop, paddingBottom } = getComputedStyle(container);
  return container.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
}

/** The end of the transcript is in view or within `slack` below it, whatever
 *  room a floor holds under it. */
export function showsContentEnd(container: HTMLElement, slack: number): boolean {
  const natural = container.querySelector("[data-chat-natural-content]");
  const paneBottom = container.getBoundingClientRect().bottom - parseFloat(getComputedStyle(container).paddingBottom);
  return !!natural && natural.getBoundingClientRect().bottom <= paneBottom + slack;
}

/** Putting the reader back on the line they hold leaves them within `slack` of the end. */
export function heldAtContentEnd(container: HTMLElement, held: ScrollAnchor | null, slack: number): boolean {
  const end = (naturalContentBottom(container) ?? container.scrollHeight) - contentViewportHeight(container);
  const delta = held && anchorRowPresent(container, held) ? measureAnchorDelta(container, held) : 0;
  return container.scrollTop + delta >= end - slack;
}

export function writeContentFloor(container: HTMLElement, floor: number): void {
  const content = floorElement(container);
  if (!content) return;
  if (floor) content.style.minHeight = `${floor}px`;
  else content.style.removeProperty("min-height");
}

export function hasContentFloor(container: HTMLElement): boolean {
  return !!floorElement(container)?.style.minHeight;
}

/** What the following pin promised, relative to a row anchor so content
 *  removed/added ABOVE the anchor moves the promise with it. */
type ToolGeometry = {
  height: number;
  expanded: boolean;
  layoutPolicy: string | undefined;
  failed: boolean;
  width: number;
  status: string | undefined;
  element: HTMLElement;
  /** Fully above the visible area, so its size changes belong to scrollTop. */
  above: boolean;
};

type PendingToolCredit = { element: HTMLElement; amount: number };

/** Layout policy of an automatic fold that may happen after the live turn:
 * the reasoning pane's linger fold (ReasoningPane). */
export const LATE_FOLD_POLICY = "thought";

function sameAutomaticPolicy(previous: ToolGeometry, current: ToolGeometry): boolean {
  return previous.element === current.element && current.layoutPolicy !== undefined
    && previous.layoutPolicy === current.layoutPolicy && !previous.failed && !current.failed
    // Responsive reflow alone is not a tool update. An automatic Med expansion
    // change may legitimately also change its grid width.
    && (previous.width === current.width || previous.expanded !== current.expanded || previous.status !== current.status);
}

/** A live row is normal-flow: its stale estimate reserves no room. Once
 * absolute, the measured-size difference really does inflate totalSize until
 * TanStack's next measurement commit. */
function virtualGap(row: HTMLElement): number {
  return row.style.position === "absolute" ? Math.max(0, Number(row.dataset.virtualSize || 0) - row.offsetHeight) : 0;
}

/** This row changed height and the transcript has yet to hear of it: the end of
 *  the chat is still where the old height put it. A live row is in normal flow. */
export function awaitsRowMeasure(inside: Element): boolean {
  const row = inside.closest<HTMLElement>("[data-msg-id]");
  return row?.style.position === "absolute" && !!row.dataset.virtualSize
    && Math.abs(Number(row.dataset.virtualSize) - row.offsetHeight) > 1;
}

/** The streaming wrapper and the virtualizer's measured-size lag can defer a
 * real card shrink. Bound pending credit to those ACTUAL gaps, not a timer or
 * old total height. Parallel grid cards shrink together while a row shrinks
 * once; surplus budget must not survive to credit unrelated later text/rows. */
function boundPendingCredits(credits: Map<string, PendingToolCredit>): void {
  const gaps = new Map<HTMLElement, number>();
  for (const [key, credit] of credits) {
    const wrapper = credit.element.closest<HTMLElement>('[data-streaming-height-lock]');
    const child = wrapper?.firstElementChild as HTMLElement | null;
    const row = credit.element.closest<HTMLElement>('[data-msg-id]');
    const owner = row ?? wrapper;
    if (!owner) { credits.delete(key); continue; }
    if (!gaps.has(owner)) {
      const wrapperGap = wrapper && child ? Math.max(0, wrapper.offsetHeight - child.offsetHeight) : 0;
      gaps.set(owner, wrapperGap + (row ? virtualGap(row) : 0));
    }
    const gap = gaps.get(owner)!;
    credit.amount = Math.min(credit.amount, gap);
    gaps.set(owner, gap - credit.amount);
    if (!credit.amount) credits.delete(key);
  }
}

export interface FollowRoomHold {
  anchor: ScrollAnchor;
  /** Anchor row top (content coords) when the hold was recorded. */
  anchorTop: number;
  /** Follow room already reserved at record time (0 = none). */
  floor: number;
  naturalBottom: number;
  toolHeights: Map<string, ToolGeometry>;
  /** Snapshot-only diagnostic: eligible shrink not yet reflected by the wrapper.
   * Resolution never reads this aggregate; pendingToolCredits owns the budget
   * and binds each credit to its measured card node. */
  pendingToolShrink: number;
  pendingToolCredits: Map<string, PendingToolCredit>;
  /** Shrink above the view (> 0), per row, the virtualizer hasn't measured yet. */
  pendingAbove: Map<HTMLElement, number>;
}

interface FollowRoomResolution {
  floor: number;
  room: number;
  naturalBottom: number;
  pendingToolShrink: number;
  pendingToolCredits: Map<string, PendingToolCredit>;
  pendingAbove: Map<HTMLElement, number>;
  toolActivity: boolean;
}

/** A reader's disclosure/wrap/expansion click is not automatic shrink. Forget
 * only the affected card before React/default disclosure changes its geometry;
 * sibling tool updates and already-reserved room keep their own budgets. */
export function forgetFollowRoomTool(hold: FollowRoomHold | null, target: Element): void {
  if (!hold) return;
  for (const [key, tool] of hold.toolHeights) {
    if (!tool.element.contains(target)) continue;
    hold.toolHeights.delete(key);
    hold.pendingToolCredits.delete(key);
  }
}

/** Following gestures need a retry only when they interrupted retained room. */
export function hasFollowRoom(hold: FollowRoomHold | null): boolean {
  return !!hold && hold.floor > hold.naturalBottom;
}

/** The room a tool takes. A thought alone on its reply's work rail also carries the
 * rail's own spacing, which goes when it folds (TASK-4259, globals.css), so it is
 * measured as the whole space between the rows above and below. */
function heldHeight(tool: HTMLElement): number {
  const rail = tool.dataset.toolLayoutPolicy === LATE_FOLD_POLICY ? tool.parentElement : null;
  if (!rail?.hasAttribute("data-turn-work")) return tool.offsetHeight;
  if ([...rail.children].some((child) => child !== tool && !child.hasAttribute("data-thought-tucked"))) return tool.offsetHeight;
  const row = rail.closest("[data-turn-row]");
  const above = row?.previousElementSibling;
  const below = row?.nextElementSibling;
  if (!above || !below) return tool.offsetHeight;
  return below.getBoundingClientRect().top - above.getBoundingClientRect().bottom;
}

/** Use existing stable tool anchors, not historical tool presence or text size.
 * Disappeared tools are not collapses: virtualization/eviction removes them too. */
function toolHeights(container: HTMLElement, anchorTop: number): FollowRoomHold["toolHeights"] {
  const heights: FollowRoomHold["toolHeights"] = new Map();
  const viewTop = container.getBoundingClientRect().top;
  const origin = viewTop - container.scrollTop;
  for (const tool of container.querySelectorAll<HTMLElement>('[data-scroll-anchor^="tool:"]')) {
    const top = tool.getBoundingClientRect().top;
    if (top - origin < anchorTop - 1) continue;
    // Agent/Workflow shells contain other cards. Counting both the shell's
    // shrink and its children's shrink would leave duplicate pending credit.
    if (tool.querySelector('[data-scroll-anchor^="tool:"]')) continue;
    heights.set(tool.dataset.scrollAnchor!, {
      height: heldHeight(tool),
      expanded: tool.dataset.toolExpanded === "true",
      layoutPolicy: tool.dataset.toolLayoutPolicy,
      failed: tool.dataset.toolFailed === "true",
      width: tool.offsetWidth,
      status: tool.dataset.toolStatus,
      element: tool,
      above: top + tool.offsetHeight <= viewTop + 0.5,
    });
  }
  return heights;
}

/** A card or thought above the view that changed size since the hold. */
function changesAbove(hold: FollowRoomHold, tools: FollowRoomHold["toolHeights"]) {
  return [...tools].flatMap(([key, tool]) => {
    const previous = hold.toolHeights.get(key);
    const delta = previous?.above && previous.element === tool.element ? tool.height - previous.height : 0;
    return delta ? [{ element: tool.element, delta }] : [];
  });
}

/** Before resolving: drop the streaming wrapper's floor by what folded above the
 *  view, so the transcript is already its real height when it is pinned. */
export function releaseHeightAbove(container: HTMLElement, hold: FollowRoomHold | null): void {
  const anchorTop = hold && rowAnchorContentTop(container, hold.anchor);
  if (!hold || anchorTop === null) return;
  for (const { element, delta } of changesAbove(hold, toolHeights(container, anchorTop))) {
    if (delta < 0) releaseStreamingHeight(element, -delta);
  }
}

/** How far the followed bottom moved because of size changes above the view
 *  (TASK-3962). That comes off scrollTop: it never becomes room or fills it. An
 *  absolute row's shrink reaches the transcript only once it is measured, so
 *  what hasn't arrived yet waits in `pending`. Arrival is read from that row's
 *  own gap: the transcript's net change also carries folds in view. */
function shiftAbove(hold: FollowRoomHold, tools: FollowRoomHold["toolHeights"]) {
  let shift = 0;
  const late = new Map(hold.pendingAbove);
  for (const { element, delta } of changesAbove(hold, tools)) {
    const row = element.closest<HTMLElement>("[data-msg-id]");
    if (delta < 0 && row?.style.position === "absolute") late.set(row, (late.get(row) ?? 0) - delta);
    else shift += delta;
  }
  const pending: FollowRoomHold["pendingAbove"] = new Map();
  for (const [row, amount] of late) {
    // An unmounted row keeps its old size in the total, so nothing arrives.
    if (!row.isConnected) continue;
    const waiting = Math.min(amount, virtualGap(row));
    shift -= amount - waiting;
    if (waiting) pending.set(row, waiting);
  }
  return { shift, pending };
}

/** Floor that keeps the last followed bottom in place. No hold or a vanished
 *  anchor (scope change, eviction) means no room: the old pin behavior.
 *  `canGrow` is false outside a live turn (plus grace): existing room persists
 *  and drains, but no new room is created, so load-time remeasurement or manual
 *  edits never leave blank space. Gated here, at shrink time, not at record.
 *  The one exception is a thought's linger fold (LATE_FOLD_POLICY). */
export function resolveFollowRoom(container: HTMLElement, hold: FollowRoomHold | null, canGrow: boolean, holdAll = false): FollowRoomResolution {
  const empty = { floor: 0, room: 0, naturalBottom: 0, pendingToolShrink: 0, pendingToolCredits: new Map<string, PendingToolCredit>(), pendingAbove: new Map<HTMLElement, number>(), toolActivity: false };
  if (!hold?.toolHeights) return empty;
  const natural = naturalContentBottom(container);
  const anchorTop = rowAnchorContentTop(container, hold.anchor);
  if (natural === null || anchorTop === null) return empty;
  const tools = toolHeights(container, anchorTop);
  const above = shiftAbove(hold, tools);
  const anchorDelta = anchorTop - hold.anchorTop + above.shift;
  const toolActivity = [...tools].some(([key, tool]) => {
    const previous = hold.toolHeights.get(key);
    if (previous?.above && tool.element === previous.element) return false;
    return !previous || tool.element !== previous.element || tool.expanded !== previous.expanded
      || tool.layoutPolicy !== previous.layoutPolicy || Math.abs(tool.height - previous.height) > 0.5;
  });
  // Credit is attached to the measured card node, not just a numeric budget:
  // virtualizing/remounting a row or swapping a tool with the same key cannot
  // spend its old pending shrink when the streaming wrapper later settles.
  const credits = new Map<string, PendingToolCredit>();
  // TASK-3166: a thought's reading-time fold lands seconds after the turn
  // ends, so it earns room outside the live window too; otherwise the pin
  // drops the transcript instead of the content below rising into the gap.
  const mayCredit = (tool: ToolGeometry) => canGrow || tool.layoutPolicy === LATE_FOLD_POLICY;
  for (const [key, credit] of hold.pendingToolCredits) {
    const tool = tools.get(key);
    const previous = hold.toolHeights.get(key);
    if (tool && previous && mayCredit(tool) && sameAutomaticPolicy(previous, tool)) credits.set(key, { ...credit });
  }
  for (const [key, tool] of tools) {
    const previous = hold.toolHeights.get(key);
    if (!previous || previous.above || !mayCredit(tool) || !sameAutomaticPolicy(previous, tool)) continue;
    const delta = previous.height - tool.height;
    if (delta > 0) {
      credits.set(key, { element: tool.element, amount: (credits.get(key)?.amount ?? 0) + delta });
    } else if (delta < 0 && credits.has(key)) {
      const credit = credits.get(key)!;
      credit.amount = Math.max(0, credit.amount + delta);
      if (!credit.amount) credits.delete(key);
    }
  }
  const budget = [...credits.values()].reduce((sum, credit) => sum + credit.amount, 0);
  const shrink = Math.max(0, hold.naturalBottom + anchorDelta - natural);
  // TASK-2572: with Collapse animation off nothing on screen may move down, so
  // any shrink during a live turn is held as room, not just credited card shrink.
  const consumed = holdAll && canGrow ? shrink : Math.min(shrink, budget);
  let spent = consumed;
  for (const [key, credit] of credits) {
    const amount = Math.min(credit.amount, spent);
    credit.amount -= amount;
    spent -= amount;
    if (!credit.amount) credits.delete(key);
    if (!spent) break;
  }
  boundPendingCredits(credits);
  const previousRoom = Math.max(0, hold.floor - hold.naturalBottom);
  // Preserve the amount of room, not an absolute historical bottom: holding
  // that bottom would turn every later text/row shrink into additional room,
  // even after canGrow becomes false. Growth still drains the existing room.
  const growth = Math.max(0, natural - (hold.naturalBottom + anchorDelta));
  const room = Math.max(0, previousRoom - growth) + consumed;
  const preserved = room > 0 ? natural + room : 0;
  // Off also lifts the viewport cap: clipping room drops the transcript at once.
  const floor = followRoomFloor(natural, preserved, holdAll ? Infinity : container.clientHeight);
  return {
    floor,
    room: floor ? floor - natural : 0,
    naturalBottom: natural,
    pendingToolShrink: [...credits.values()].reduce((sum, credit) => sum + credit.amount, 0),
    pendingToolCredits: credits,
    pendingAbove: above.pending,
    toolActivity,
  };
}

/** Shared production pipeline: measure once, settle room, then reconstruct the
 * floor. The controller still owns writing, pinning, and recording the hold. */
export function settleFollowRoom(
  container: HTMLElement,
  hold: FollowRoomHold | null,
  canGrow: boolean,
  advance: (room: number, toolActivity: boolean) => number,
  holdAll = false,
): FollowRoomResolution {
  const resolved = resolveFollowRoom(container, hold, canGrow, holdAll);
  const room = advance(resolved.room, resolved.toolActivity);
  return { ...resolved, room, floor: room > 0 ? resolved.naturalBottom + room : 0 };
}

/** Record the post-pin promise against the row nearest the viewport top, so
 *  only shrink BELOW it can become room. A live reply is one tall row, so inside
 *  it each card or thought also records whether it was above the view. */
export function recordFollowRoomHold(container: HTMLElement, { floor, pendingToolShrink, pendingToolCredits = new Map(), pendingAbove = new Map() }: Pick<FollowRoomResolution, "floor" | "pendingToolShrink"> & Partial<Pick<FollowRoomResolution, "pendingToolCredits" | "pendingAbove">>): FollowRoomHold | null {
  const natural = naturalContentBottom(container);
  const anchor = natural === null ? null : captureRowAnchor(container);
  const anchorTop = anchor ? rowAnchorContentTop(container, anchor) : null;
  if (natural === null || !anchor || anchorTop === null) return null;
  return { anchor, anchorTop, naturalBottom: natural, floor, toolHeights: toolHeights(container, anchorTop), pendingToolShrink, pendingToolCredits, pendingAbove };
}
