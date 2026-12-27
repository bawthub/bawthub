// TASK-4289: closing a half-written task asks first, and discarding it takes its pictures too.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

let hasImages = false;
let cleared = 0;
const nothing = () => null;
mock.module("@/app/chat/useImageAttachments", {
  namedExports: { useImageAttachments: () => ({ hasImages, images: [], clearImages: () => { cleared++; } }) },
});
mock.module("@/app/chat/ImagePreviewStrip", { defaultExport: nothing });
mock.module("@/lib/bots/useBotIcon", { namedExports: { useBotIcon: () => nothing } });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [] }), isAgentBot: () => true } });
mock.module("@/lib/botOrder", { namedExports: { useBotOrder: () => [], sortBySavedOrder: (bots: unknown[]) => bots } });

let TaskCreateDialog: typeof import("./TaskCreateDialog").default;
let ProjectCreateDialog: typeof import("../projects/ProjectCreateDialog").default;
let ConfirmHost: typeof import("@/lib/ui/confirmAction").ConfirmHost;
before(async () => {
  Object.assign(globalThis, { Event: win.Event });
  globalThis.fetch = async () => Response.json({ bot: null });
  ({ default: TaskCreateDialog } = await import("./TaskCreateDialog"));
  ({ default: ProjectCreateDialog } = await import("../projects/ProjectCreateDialog"));
  ({ ConfirmHost } = await import("@/lib/ui/confirmAction"));
});

const press = (label: string) => act(async () => {
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!.click();
});
const asked = () => [...document.querySelectorAll("button")].some((b) => b.textContent === "Keep editing");

async function show(t: { after: (fn: () => Promise<void>) => void }, dialog: (onClose: () => void) => React.ReactNode) {
  cleared = 0;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  const state = { closed: 0, clearedOnOpen: 0 };
  await act(async () => root.render(<>{dialog(() => { state.closed++; })}<ConfirmHost /></>));
  state.clearedOnOpen = cleared;
  cleared = 0;
  return state;
}
const type = (placeholder: RegExp, text: string) => act(async () => {
  const el = [...document.querySelectorAll("input")].find((i) => placeholder.test(i.placeholder))!;
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(el, text);
  el.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
});

test("an untouched new task closes without asking", async (t) => {
  hasImages = false;
  const state = await show(t, (onClose) => <TaskCreateDialog projects={[]} onClose={onClose} />);
  await press("Cancel");
  assert.equal(state.closed, 1);
});

test("a written new task stays open until the user discards it", async (t) => {
  hasImages = false;
  const state = await show(t, (onClose) => <TaskCreateDialog projects={[]} onClose={onClose} />);
  await type(/Refactor/, "Half a thought");
  await press("Cancel");
  assert.equal(state.closed, 0);
  await press("Keep editing");
  assert.equal(state.closed, 0);
  assert.equal(cleared, 0);
  await press("Cancel");
  await press("Discard");
  assert.equal(state.closed, 1);
});

test("a picture alone asks too, and discarding clears it", async (t) => {
  hasImages = true;
  const state = await show(t, (onClose) => <TaskCreateDialog projects={[]} onClose={onClose} />);
  await press("Cancel");
  assert.ok(asked());
  await press("Discard");
  assert.deepEqual([state.closed, cleared], [1, 1]);
});

test("a new task opens without pictures left by an earlier one, and typing keeps its own", async (t) => {
  hasImages = false;
  const state = await show(t, (onClose) => <TaskCreateDialog projects={[]} onClose={onClose} />);
  assert.equal(state.clearedOnOpen, 1);
  await type(/Refactor/, "With a picture");
  assert.equal(cleared, 0);
});

test("a written new project asks before closing", async (t) => {
  const state = await show(t, (onClose) => <ProjectCreateDialog onClose={onClose} onCreated={() => {}} />);
  await type(/bawthub/, "New idea");
  await press("Cancel");
  assert.equal(state.closed, 0);
  await press("Discard");
  assert.equal(state.closed, 1);
});
