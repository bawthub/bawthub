import assert from "node:assert/strict";
import test from "node:test";
import type { ClientRect, Collision, CollisionDetection } from "@dnd-kit/core";
import { BACKLOG_LANE, KANBAN_LANES } from "@/lib/taskBoard";
import { BOARD_FRAME_ATTR, CARD_SCROLL_ATTR, boardCollision, dropSlot, type BoardDropData } from "./boardDrop";

const todo = KANBAN_LANES.find((l) => l.id === "todo")!;
const rect = (top: number, height: number, left = 0, width = 280): ClientRect =>
  ({ top, height, left, width, bottom: top + height, right: left + width });

test("dropSlot: before a card above its middle, after it below; the column anchors after its last card", () => {
  const card: BoardDropData = { lane: todo, cardId: "TASK-2" };
  assert.deepEqual(dropSlot({ data: card, rect: rect(100, 80) }, rect(90, 80)), { placement: "before", anchorId: "TASK-2" });
  assert.deepEqual(dropSlot({ data: card, rect: rect(100, 80) }, rect(130, 80)), { placement: "after", anchorId: "TASK-2" });
  assert.deepEqual(dropSlot({ data: { lane: todo, lastId: "TASK-7" }, rect: rect(0, 800) }, rect(700, 80)), { placement: "after", anchorId: "TASK-7" });
  assert.equal(dropSlot({ data: { lane: todo }, rect: rect(0, 800) }, rect(700, 80)), null, "no visible card: the bottom");
});

/** A droppable for collision tests: its rect, data, the scroll box and the column frame its node sits in. */
function target(id: string, r: ClientRect, data: BoardDropData, scrollBox?: ClientRect, frameBox?: ClientRect, stripBox?: ClientRect) {
  const column = frameBox && {
    querySelector: (sel: string) => (sel === `[${BOARD_FRAME_ATTR}]` ? { getBoundingClientRect: () => frameBox } : null),
  };
  const node = {
    parentElement: stripBox && { getBoundingClientRect: () => stripBox },
    closest: (sel: string) =>
      sel === `[${CARD_SCROLL_ATTR}]` && scrollBox ? { getClientRects: () => [scrollBox] }
      : sel === "[data-lane]" ? column ?? null
      : null,
  };
  return { id, rect: r, container: { id, key: id, data: { current: data }, disabled: false, node: { current: node }, rect: { current: r } } };
}

function collide(pointer: { x: number; y: number }, targets: ReturnType<typeof target>[]): string[] {
  const args = {
    active: {}, collisionRect: rect(pointer.y, 1, pointer.x, 1), pointerCoordinates: pointer,
    droppableRects: new Map(targets.map((t) => [t.id, t.rect])),
    droppableContainers: targets.map((t) => t.container),
  } as unknown as Parameters<CollisionDetection>[0];
  return boardCollision(args).map((c: Collision) => String(c.id));
}

test("boardCollision: a card beats the drawer beats the column", () => {
  const scroll = rect(40, 500);
  const column = target("col:todo", rect(0, 800), { lane: todo });
  const card = target("card:TASK-1", rect(100, 80), { lane: todo, cardId: "TASK-1" }, scroll);
  const drawer = target("drawer:backlog", rect(560, 200), { lane: BACKLOG_LANE, drawer: true });
  assert.deepEqual(collide({ x: 50, y: 120 }, [column, card, drawer]), ["card:TASK-1", "col:todo"]);
  assert.deepEqual(collide({ x: 50, y: 600 }, [column, card, drawer]), ["drawer:backlog", "col:todo"]);
  assert.deepEqual(collide({ x: 50, y: 20 }, [column, card, drawer]), ["col:todo"]);
});

test("boardCollision: a card scrolled out of its column under the drawer is not a target", () => {
  const scroll = rect(40, 500);
  const column = target("col:todo", rect(0, 800), { lane: todo });
  // Scrolled down past the list's bottom edge (540): it lies under the drawer.
  const hidden = target("card:TASK-9", rect(560, 80), { lane: todo, cardId: "TASK-9" }, scroll);
  const drawer = target("drawer:backlog", rect(560, 200), { lane: BACKLOG_LANE, drawer: true });
  assert.deepEqual(collide({ x: 50, y: 600 }, [column, hidden, drawer]), ["drawer:backlog", "col:todo"]);
});

test("boardCollision: the space under a short column is that column, inside the strip of columns only", () => {
  const strip = rect(100, 700, 0, 500);
  const short = target("col:doing", rect(100, 90), { lane: todo }, undefined, undefined, strip);
  const tall = target("col:todo", rect(100, 700, 290), { lane: todo }, undefined, undefined, strip);
  const tab = target("tab:todo", rect(20, 40), { lane: todo }, undefined, undefined, strip);
  assert.deepEqual(collide({ x: 50, y: 500 }, [tab, short, tall]), ["col:doing"]);
  assert.deepEqual(collide({ x: 300, y: 500 }, [tab, short, tall]), ["col:todo"]);
  assert.deepEqual(collide({ x: 285, y: 500 }, [tab, short, tall]), [], "between two columns");
  assert.deepEqual(collide({ x: 50, y: 80 }, [tab, short, tall]), [], "above it");
  assert.deepEqual(collide({ x: 50, y: 850 }, [tab, short, tall]), [], "below the board");
  assert.deepEqual(collide({ x: 520, y: 850 }, [tab, short, tall]), [], "beside the board, where a scrolled column would be");
});

test("boardCollision: letting go in the margin beside the board is the column at that edge", () => {
  const strip = rect(100, 700, 24, 836);
  const first = target("col:review", rect(100, 90, 24, 264), { lane: todo }, undefined, undefined, strip);
  const last = target("col:done", rect(100, 90, 596, 264), { lane: todo }, undefined, undefined, strip);
  assert.deepEqual(collide({ x: 862, y: 120 }, [first, last]), ["col:done"]);
  assert.deepEqual(collide({ x: 862, y: 450 }, [first, last]), ["col:done"], "under a short column");
  assert.deepEqual(collide({ x: 10, y: 450 }, [first, last]), ["col:review"]);
  assert.deepEqual(collide({ x: 900, y: 120 }, [first, last]), [], "a pinned chat, not the margin");
  assert.deepEqual(collide({ x: 862, y: 90 }, [first, last]), [], "above the board");
});

test("boardCollision: on phones a column under the pager tabs leaves the tabs the target", () => {
  // The column reaches up to the app nav (58) under the chrome; its frame,
  // the part on screen, starts below the tabs (91–141 once they pin).
  const frame = rect(149, 600);
  const scroll = rect(58, 690);
  const column = target("col:doing", rect(58, 700), { lane: todo }, undefined, frame);
  const hidden = target("card:TASK-3", rect(80, 80), { lane: todo, cardId: "TASK-3" }, scroll, frame);
  const tab = target("tab:todo", rect(91, 44, 0, 100), { lane: todo });
  assert.deepEqual(collide({ x: 50, y: 110 }, [column, hidden, tab]), ["tab:todo"]);
  const shown = target("card:TASK-4", rect(200, 80), { lane: todo, cardId: "TASK-4" }, scroll, frame);
  assert.deepEqual(collide({ x: 50, y: 220 }, [column, shown, tab]), ["card:TASK-4", "col:doing"]);
});
