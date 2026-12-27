import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before } from "node:test";
import React, { act } from "react";
import type { TuningSetting } from "./tuningModel";

let TuningRow: typeof import("./TuningRow").TuningRow;
let ui: typeof import("@/lib/ui");
let ConfirmHost: typeof import("@/lib/ui/confirmAction").ConfirmHost;
before(async () => {
  Object.assign(globalThis, { getComputedStyle: win.getComputedStyle.bind(win), ResizeObserver: win.ResizeObserver });
  ({ TuningRow } = await import("./TuningRow"));
  ui = await import("@/lib/ui");
  ({ ConfirmHost } = await import("@/lib/ui/confirmAction"));
});

const setting: TuningSetting = {
  key: "sample_limit", label: "Sample limit", help: "", group: "Other", kind: "number",
  defaultValue: 5, globalOnly: true, overrides: [],
};

test("Enter pressed again during a save sends it once, and an unsaved value asks before leaving", async () => {
  const sent: unknown[] = [];
  let finish = () => {};
  let left: boolean | null = null;
  function Leave() {
    const { confirmLeave } = ui.useUnsavedChanges();
    return <button type="button" data-leave onClick={() => void confirmLeave().then((ok) => { left = ok; })}>Go</button>;
  }
  const { host } = await mountTest(<ui.SaveBarScope>
    <TuningRow setting={setting} viewBot={null} botName={(slug) => slug} botIcon={() => undefined} bots={[]} actions={{
      save: (_setting, _scope, value) => { sent.push(value); return new Promise<void>((resolve) => { finish = resolve; }); },
      remove: async () => {},
    }} /><Leave /><ConfirmHost /></ui.SaveBarScope>);
  const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
  const input = () => host.querySelector("input")!;
  const enter = () => act(async () => {
    input().dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }) as unknown as Event);
  });

  await click(host.querySelector('[aria-label="Edit sample_limit"]'));
  await click(host.querySelector("[data-leave]"));
  assert.equal(left, true, "opening the editor alone is nothing to lose");

  await click(host.querySelector('[aria-label="Edit sample_limit"]'));
  if (!host.querySelector("input")) await click(host.querySelector('[aria-label="Edit sample_limit"]'));
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input(), "9");
    input().dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  left = null;
  await click(host.querySelector("[data-leave]"));
  assert.match(document.querySelector('[role="dialog"]')?.textContent ?? "", /Leave without saving/);
  await click([...document.querySelectorAll("button")].find((b) => b.textContent === "Stay"));
  assert.equal(left, false);

  await enter();
  await enter();
  assert.deepEqual(sent, [9]);
  assert.equal(input().readOnly, true);
  await act(async () => finish());
  assert.ok(!host.querySelector("input"));
});
