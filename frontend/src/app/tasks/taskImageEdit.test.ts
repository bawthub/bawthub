import assert from "node:assert/strict";
import test from "node:test";
import { applyImageUrlsEdit, parseImageUrlsEdit } from "../../../server/lib/taskImageEdits";
import { applyTaskImageEdit, settleOptimistic, taskImageEditPatch, type TaskImageEditPatch } from "./taskImageEdit";

type T = { imageUrls: string[]; title: string };

test("a saved image override yields to a newer task that has more images than it", () => {
  // Codex r1: PATCH returned [old,mine]; a bot added before the refetch landed.
  const atSave: T = { imageUrls: ["/u/old"], title: "x" };
  const refreshed: T = { imageUrls: ["/u/old", "/u/mine", "/u/bot"], title: "x" };
  assert.deepEqual(settleOptimistic(refreshed, { imageUrls: ["/u/old", "/u/mine"] }, atSave), {});
});

test("a saved image override stays until the task actually reloads", () => {
  const atSave: T = { imageUrls: ["/u/old"], title: "x" };
  assert.equal(settleOptimistic(atSave, { imageUrls: ["/u/old", "/u/mine"] }, atSave), null);
});

test("an unsaved image override only clears on an equal list; other pending fields stay", () => {
  const task: T = { imageUrls: ["/u/old"], title: "x" };
  assert.equal(settleOptimistic({ ...task }, { imageUrls: ["/u/old", "/u/mine"] }, null), null);
  assert.deepEqual(settleOptimistic({ ...task, imageUrls: ["/u/old", "/u/mine"] }, { imageUrls: ["/u/old", "/u/mine"] }, null), {});
  const newer: T = { imageUrls: ["/u/old", "/u/bot"], title: "x" };
  assert.deepEqual(settleOptimistic(newer, { imageUrls: ["/u/old"], title: "pending" }, task), { title: "pending" });
});

/** What the server does with a PATCH body against the list it holds under the row lock. */
function serverApply(held: string[], body: TaskImageEditPatch): string[] {
  const parsed = parseImageUrlsEdit(body);
  assert.ok(parsed.ok && parsed.value, "the client body is a valid image edit");
  return applyImageUrlsEdit(held, parsed.value) ?? held;
}

test("an edit sends only the named images, never the whole list", () => {
  assert.deepEqual(taskImageEditPatch({ add: ["/u/new"] }), { imageUrlsAdd: ["/u/new"] });
  assert.deepEqual(taskImageEditPatch({ remove: ["/u/old"] }), { imageUrlsRemove: ["/u/old"] });
  assert.deepEqual(taskImageEditPatch({ add: [], remove: [] }), {});
  assert.ok(!("imageUrls" in taskImageEditPatch({ add: ["/u/x"], remove: ["/u/y"] })));
});

test("a removal in the UI keeps an image a bot added after the UI read the task", () => {
  const uiRead = ["/u/a", "/u/b"];
  const held = [...uiRead, "/u/bot"]; // a bot's add_image_urls landed meanwhile
  const after = serverApply(held, taskImageEditPatch({ remove: ["/u/a"] }));
  assert.deepEqual(after, ["/u/b", "/u/bot"]);
});

test("an upload in the UI keeps an image a bot added after the UI read the task", () => {
  const held = ["/u/a", "/u/bot"];
  const after = serverApply(held, taskImageEditPatch({ add: ["/u/mine"] }));
  assert.deepEqual(after, ["/u/a", "/u/bot", "/u/mine"]);
});

test("the optimistic list matches what the server computes from the same list", () => {
  const cases: Array<[string[], { add?: string[]; remove?: string[] }]> = [
    [["/u/a", "/u/b"], { remove: ["/u/a"] }],
    [["/u/a"], { add: ["/u/a", "/u/c"] }],
    [[], { add: ["/u/x"] }],
    [["/u/a", "/u/b"], { add: ["/u/c"], remove: ["/u/b"] }],
  ];
  for (const [current, edit] of cases) {
    assert.deepEqual(applyTaskImageEdit(current, edit), serverApply(current, taskImageEditPatch(edit)));
  }
});
