import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before } from "node:test";
import React, { act, useState } from "react";

let NewPromptDialog: typeof import("./NewPromptDialog").default;
let bar: typeof import("@/lib/ui/SaveBar");
let ConfirmHost: typeof import("@/lib/ui/confirmAction").ConfirmHost;
before(async () => {
  Object.assign(globalThis, { getComputedStyle: win.getComputedStyle.bind(win), ResizeObserver: win.ResizeObserver });
  ({ default: NewPromptDialog } = await import("./NewPromptDialog"));
  bar = await import("@/lib/ui/SaveBar");
  ({ ConfirmHost } = await import("@/lib/ui/confirmAction"));
});

test("TASK-4302: a typed key or title asks before leaving; an empty dialog doesn't", async () => {
  let leave!: () => Promise<boolean>;
  function Leave() { leave = bar.useUnsavedChanges().confirmLeave; return null; }
  function Page() {
    const [open, setOpen] = useState(true);
    return <bar.SaveBarScope><Leave />
      {open && <NewPromptDialog prompts={[]} onCreated={() => {}} onClose={() => setOpen(false)} />}
      <ConfirmHost /></bar.SaveBarScope>;
  }
  await mountTest(<Page />);
  const title = () => document.querySelector<HTMLInputElement>('[placeholder="Optional friendly name"]');
  const answer = (label: string) => act(async () => {
    [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === label)!.click();
  });
  assert.equal(await leave(), true);
  assert.ok(title());
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(title(), "Sample");
    title()!.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  let left!: Promise<boolean>;
  await act(async () => { left = leave(); });
  await answer("Stay");
  assert.equal(await left, false);
  assert.equal(title()?.value, "Sample");
  await act(async () => { left = leave(); });
  await answer("Leave");
  assert.equal(await left, true);
  assert.ok(!title());
});
