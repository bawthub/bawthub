import assert from "node:assert/strict";
import { test } from "node:test";

import type { CollisionDetection } from "@dnd-kit/core";

import { draggedSlug, dropTarget, routeFirst } from "./botModelDrag";

test("a dragged chip names its bot, from the summary list as from the library", () => {
  assert.equal(draggedSlug("bot:al", { slug: "al" }), "al");
  assert.equal(draggedSlug("bot:route-map/al", { slug: "al" }), "al");
  assert.equal(draggedSlug("bot:al", undefined), "al");
});

test("a model row drop names only the model", () => {
  assert.deepEqual(dropTarget("model:opus", undefined), { modelKey: "opus" });
});

test("a route row drop names the model and the exact endpoint", () => {
  assert.deepEqual(dropTarget("route:7", { modelKey: "opus", endpointId: 7 }), { modelKey: "opus", endpointId: 7 });
});

test("unknown ids and malformed route data are not drop targets", () => {
  assert.equal(dropTarget("bot:al", undefined), null);
  assert.equal(dropTarget("route:7", undefined), null);
  assert.equal(dropTarget("route:7", { modelKey: "opus", endpointId: "7" }), null);
});

// The pointer over a route row is also over its model row; the route must win.
type Args = Parameters<CollisionDetection>[0];
function argsUnderPointer(...ids: string[]): Args {
  const rect = { top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100 };
  return {
    active: { id: "bot:al" },
    collisionRect: rect,
    droppableRects: new Map(ids.map((id) => [id, rect])),
    droppableContainers: ids.map((id) => ({ id })),
    pointerCoordinates: { x: 50, y: 50 },
  } as unknown as Args;
}

test("a route row under the pointer wins over its model row", () => {
  assert.deepEqual(routeFirst(argsUnderPointer("model:opus", "route:7")).map((hit) => hit.id), ["route:7"]);
});

test("without a route row the model row still takes the drop", () => {
  assert.deepEqual(routeFirst(argsUnderPointer("model:opus")).map((hit) => hit.id), ["model:opus"]);
});
