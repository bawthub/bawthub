// Settings' row (TASK-4960): plain items that drop their pages down on hover, click, tap or keyboard.
import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before } from "node:test";
import React, { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { DEFAULT_NAVIGATION_PAYLOAD } from "@/lib/navigation/home";
import { resolveMainMenu } from "@/lib/navigation/main";
import { pageGroupEntriesFor } from "@/lib/navigation/pageGroups";
import type { ResolvedMainMenuItem } from "@/lib/navigation/types";

let SectionTabStrip: typeof import("./SectionTabStrip").default;
before(async () => {
  Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  ({ default: SectionTabStrip } = await import("./SectionTabStrip"));
});

const section = resolveMainMenu(DEFAULT_NAVIGATION_PAYLOAD).find((entry) => entry.kind === "LINK" && entry.destinationKey === "settings") as ResolvedMainMenuItem;
const groups = pageGroupEntriesFor(section)!;
const page = groups[0]!.children[0]!;

async function mountRow() {
  const { host } = await mountTest(
    <MemoryRouter initialEntries={[page.href]}><SectionTabStrip entries={groups} dropdowns /></MemoryRouter>);
  const trigger = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.startsWith(label))!;
  const send = (el: Element, event: unknown, wait = 0) => act(async () => {
    el.dispatchEvent(event as Event);
    await new Promise((resolve) => setTimeout(resolve, wait));
  });
  const pointer = (type: string, pointerType: string) => new win.PointerEvent(type, { bubbles: true, pointerType });
  const click = async (el: Element, pointerType: string) => {
    await send(el, pointer("pointerdown", pointerType));
    await send(el, new win.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  };
  const open = () => [...host.querySelectorAll("button[aria-expanded=true]")].map((button) => button.textContent);
  const shown = () => [...document.querySelectorAll("body > div ul a[href]")].map((a) => a.textContent);
  return { host, trigger, send, pointer, click, open, shown };
}

test("every group shows, with no More, and the open page is named on its group", async () => {
  const { host } = await mountRow();
  assert.deepEqual([...host.querySelectorAll("button")].map((button) => button.textContent), [
    `Personal · ${page.label}`, ...groups.slice(1).map((group) => group.label),
  ]);
});

test("a mouse opens a group by hovering, a click keeps it open, and leaving closes it", async () => {
  const { trigger, send, pointer, click, open, shown } = await mountRow();
  await send(trigger("System"), pointer("pointerover", "mouse"), 200);
  assert.deepEqual(open(), ["System"]);
  assert.deepEqual(shown(), groups[2]!.children.map((child) => child.label));
  const panel = document.getElementById(trigger("System").getAttribute("aria-controls")!)!;
  assert.equal(panel.textContent, shown().join(""), "the item's name isn't repeated as a heading");
  assert.match(panel.className, /border-t-0/, "the panel joins its item, like the top menu's");
  await click(trigger("System"), "mouse");
  assert.deepEqual(open(), ["System"]);
  await send(trigger("System"), pointer("pointerout", "mouse"), 0);
  await send(trigger("Look"), pointer("pointerover", "mouse"), 50);
  assert.deepEqual(open(), ["Look & layout"], "one at a time, and switching is instant");
  await send(trigger("Look"), pointer("pointerout", "mouse"), 300);
  assert.deepEqual(open(), []);
});

test("a tap opens and closes a group; touching never opens it by hover", async () => {
  const { trigger, send, pointer, click, open } = await mountRow();
  await send(trigger("System"), pointer("pointerover", "touch"), 200);
  assert.deepEqual(open(), []);
  await click(trigger("System"), "touch");
  assert.deepEqual(open(), ["System"]);
  await click(trigger("System"), "touch");
  assert.deepEqual(open(), []);
});

test("the keyboard opens a group on its first page, and Escape returns to it", async () => {
  const { trigger, send, open } = await mountRow();
  trigger("System").focus();
  await send(trigger("System"), new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }), 20);
  assert.deepEqual(open(), ["System"]);
  assert.equal(document.activeElement?.textContent, groups[2]!.children[0]!.label);
  await send(document.activeElement!, new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }), 20);
  assert.deepEqual(open(), []);
  assert.ok(document.activeElement === trigger("System"));
});
