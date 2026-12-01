// Where a board drag lands (TASK-1380). Three kinds of drop target, each
// carrying a lane (boardModel): a column or pager tab, a drawer (Backlog, Archived),
// and, in a focused lane (To do), each card, so a drop can land between two
// cards. A card target and its column overlap, so the innermost wins.

import { pointerWithin, type ClientRect, type Collision, type CollisionDetection } from "@dnd-kit/core";
import type { BoardLane } from "@/lib/taskBoard";
import type { DropSlot } from "./boardModel";

/** Data on a column, pager tab or drawer drop target. */
export interface LaneDropData {
  lane: BoardLane;
  /** Column: the last card it shows, the anchor for a drop below the cards. */
  lastId?: string;
  /** A drawer (Backlog, Archived), which sits inside another lane's column. */
  drawer?: true;
}

/** Data on a card drop target in a focused lane. */
export interface CardDropData {
  lane: BoardLane;
  cardId: string;
}

export type BoardDropData = LaneDropData | CardDropData;

/** Marks card viewports: targets must be inside every ancestor with a layout box.
 * Responsive display:contents wrappers have no client rects and do not clip. */
export const CARD_SCROLL_ATTR = "data-board-scroll";
/**
 * Marks a column's frame layer, the part of the column on screen. On phones a
 * column runs up under the board's chrome, clipped at its frame
 * (useBoardChrome), so a target in a column counts only inside the frame.
 */
export const BOARD_FRAME_ATTR = "data-board-frame";

const contains = (box: { top: number; bottom: number; left: number; right: number }, p: { x: number; y: number }) =>
  p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom;

const isCard = (data: unknown): data is CardDropData => !!data && typeof (data as CardDropData).cardId === "string";
const isDrawer = (data: unknown) => !!(data as LaneDropData | undefined)?.drawer;

/**
 * pointerWithin, innermost first: a card, then the drawer, then a column or
 * tab. dnd-kit does not clip targets to what is visible, so a card scrolled
 * out of its column, under the drawer or header, still "contains" the
 * pointer; such a card is dropped unless the pointer is also inside the
 * card's scroll container. Likewise a target in a column counts only inside
 * the column's frame: on phones the column reaches under the pager tabs, which
 * must stay drop targets.
 */
export const boardCollision: CollisionDetection = (args) => {
  const { pointerCoordinates } = args;
  const rank = (c: Collision) => {
    const data = c.data?.droppableContainer?.data?.current;
    return isCard(data) ? 0 : isDrawer(data) ? 1 : 2;
  };
  return pointerWithin(args)
    .filter((c) => {
      const container = c.data?.droppableContainer;
      const node = container?.node.current;
      if (!node || !pointerCoordinates) return true;
      const frame = node.closest("[data-lane]")?.querySelector(`[${BOARD_FRAME_ATTR}]`)?.getBoundingClientRect();
      if (frame && !contains(frame, pointerCoordinates)) return false;
      if (isCard(container.data.current)) {
        // Desktop scrolls the inner stack; phones scroll its outer chrome-inset
        // wrapper. Intersect both real boxes, skipping boxless display:contents.
        let scroll: Element | null = node.closest(`[${CARD_SCROLL_ATTR}]`);
        while (scroll) {
          for (const box of Array.from(scroll.getClientRects())) {
            if (!contains(box, pointerCoordinates)) return false;
          }
          scroll = scroll.parentElement?.closest(`[${CARD_SCROLL_ATTR}]`) ?? null;
        }
      }
      return true;
    })
    .sort((a, b) => rank(a) - rank(b));
};

/**
 * The slot a drop on `over` means in a focused lane: before a card when the
 * dragged card's middle is above that card's middle, after it otherwise; on
 * the column itself, after the last card it shows; null (the bottom of the
 * order) when it shows none.
 */
export function dropSlot(
  over: { data: BoardDropData; rect: ClientRect },
  dragged: ClientRect | null,
): DropSlot | null {
  const { data } = over;
  if (isCard(data)) {
    const middle = (r: ClientRect) => r.top + r.height / 2;
    const before = !!dragged && middle(dragged) < middle(over.rect);
    return { placement: before ? "before" : "after", anchorId: data.cardId };
  }
  return data.lastId ? { placement: "after", anchorId: data.lastId } : null;
}
