import assert from "node:assert/strict";
import { test } from "node:test";

import { draggedSlug, dropTarget } from "./botModelDrag";

test("a dragged chip names its bot, from the summary list as from the library", () => {
  assert.equal(draggedSlug("bot:al", { slug: "al" }), "al");
  assert.equal(draggedSlug("bot:route-map/al", { slug: "al" }), "al");
  assert.equal(draggedSlug("bot:al", undefined), "al");
});

test("a route row drop names the model and the exact endpoint", () => {
  assert.deepEqual(dropTarget("route:7", { modelKey: "opus", endpointId: 7 }), { modelKey: "opus", endpointId: 7 });
});

test("unknown ids and malformed route data are not drop targets", () => {
  assert.equal(dropTarget("bot:al", undefined), null);
  assert.equal(dropTarget("route:7", undefined), null);
  assert.equal(dropTarget("route:7", { modelKey: "opus", endpointId: "7" }), null);
});
