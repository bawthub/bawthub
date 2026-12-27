import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { before } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { pushOverlayEscape } from "@/lib/ui/overlayStack";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, HTMLElement: { configurable: true, value: win.HTMLElement },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  ResizeObserver: { configurable: true, value: class { observe() {} disconnect() {} } },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

createRequire(import.meta.url).extensions[".css"] = () => {};
let StatusChip: typeof import("./ComposerTurnStatus").StatusChip;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ StatusChip } = await import("./ComposerTurnStatus"));
  ({ createRoot } = await import("react-dom/client"));
});

test("TASK-3866: the status pill opens to the live full text and closes on press, outside press or Escape", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (label: string, elapsed: string) => act(async () => root.render(
    <StatusChip status={{ label, shortLabel: "Short", tone: "busy" }} elapsed={elapsed} />));
  const button = () => host.querySelector("button")!;
  const text = () => host.querySelector("[data-composer-turn-label]")!.textContent;
  const expanded = () => button().getAttribute("aria-expanded");
  const press = () => act(async () => button().click());
  const fire = (target: EventTarget, event: unknown) => act(async () => { target.dispatchEvent(event as Event); });

  await render("Running Bash: first full message", "0:05");
  assert.equal(expanded(), "false");
  await press();
  assert.equal(expanded(), "true");
  assert.equal(text(), "Running Bash: first full message");

  await render("Running Read: second full message", "0:02");
  assert.equal(expanded(), "true", "a status change keeps it open");
  assert.equal(text(), "Running Read: second full message");

  await fire(button(), new win.Event("pointerdown", { bubbles: true }));
  assert.equal(expanded(), "true", "pressing inside is not an outside press");
  await press();
  assert.equal(expanded(), "false");

  await press();
  await fire(document.body, new win.Event("pointerdown", { bubbles: true }));
  assert.equal(expanded(), "false");

  let underClosed = 0;
  const popUnder = pushOverlayEscape(win as unknown as EventTarget, () => { underClosed++; });
  await press();
  await fire(document.body, new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert.equal(expanded(), "false");
  assert.equal(underClosed, 0, "Escape only closes the pill");
  popUnder();

  const down = new win.MouseEvent("mousedown", { bubbles: true, cancelable: true });
  await fire(button(), down);
  assert.equal(down.defaultPrevented, true, "a press never moves focus");

  await act(async () => root.unmount());
  host.remove();
});
