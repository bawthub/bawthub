import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldDismissOnScroll } from "./botCardDismiss";

// TASK-3008: a live update auto-scrolls the chat transcript beside the rail.
// That scroll must not close an open bot card; a scroll that moves its anchor
// (the rail, or the page) still does.
test("bot card closes only on scrolls that move its anchor", () => {
  const avatar = { nodeType: 1 } as unknown as Node;
  const card = { contains: (n: Node) => n === inCard } as unknown as Node;
  const inCard = { nodeType: 1 } as unknown as Node;
  const scroller = (holds: boolean, rect = { left: 0, right: 100, top: 0, bottom: 100 }) =>
    ({ nodeType: 1, contains: () => holds, getBoundingClientRect: () => rect }) as unknown as EventTarget;
  const transcript = scroller(false);
  const rail = scroller(true);
  assert.equal(shouldDismissOnScroll(transcript, card, avatar), false);
  assert.equal(shouldDismissOnScroll(rail, card, avatar), true);
  assert.equal(shouldDismissOnScroll(inCard, card, avatar), false);
  assert.equal(shouldDismissOnScroll({ nodeType: 9 } as unknown as EventTarget, card, avatar), true);
  // A summoned Home card has only its tile's rect.
  assert.equal(shouldDismissOnScroll(transcript, card, { x: 50, y: 50 }), true);
  assert.equal(shouldDismissOnScroll(transcript, card, { x: 500, y: 50 }), false);
});
