import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { act, createElement, createRef, useState } from "react";
import AnchoredPopover from "./AnchoredPopover";

const src = fileURLToPath(new URL("../../", import.meta.url));
// Numbers from 100 up compete with the named layers in globals.css.
const bigLayer = /z-\[\d{3,}\]|\bz-\d{3,}\b|z-?index["']?\s*[:=]\s*\{?\s*["']?\d{3,}/i;
const exempt = [
  // The Campus map orders its own buildings and signs; its frame is isolated from the app.
  "app/(app)/(dashboard)/tools/campus/",
  // A key-event readout switched on by hand, over everything including the call.
  "app/chat/keyDiagnostics.ts",
];

test("nothing sets its own big stacking number: use the named layers in globals.css", () => {
  const found = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.(tsx?|css)$/.test(path) && !/\.(test|browser)\.tsx?$/.test(path))
    .filter((path) => !exempt.some((prefix) => path.startsWith(prefix)))
    .flatMap((path) => readFileSync(join(src, path), "utf8").split("\n")
      .flatMap((line, i) => bigLayer.test(line) && !/--z-index-/.test(line) ? [`${path}:${i + 1}`] : []));
  assert.deepEqual(found, []);
  assert.match(readFileSync(join(src, "app/(app)/(dashboard)/tools/campus/CampusMapFrame.tsx"), "utf8"), /campus-map-frame isolate/);
});

test("the menu-bar menus use the shared popover, which Escape and an outside press close", async () => {
  for (const file of ["AccountMenu", "BotDropdown", "NotificationCenterControl", "providers/ProviderHealthIndicator"]) {
    const source = readFileSync(join(src, "app", `${file}.tsx`), "utf8");
    assert.match(source, /<AnchoredPopover/, file);
    assert.doesNotMatch(source, /createPortal/, file);
  }
  const window = new Window({ url: "http://localhost/" });
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: window },
    document: { configurable: true, value: window.document },
    HTMLElement: { configurable: true, value: window.HTMLElement },
    requestAnimationFrame: { configurable: true, value: () => 0 },
    cancelAnimationFrame: { configurable: true, value: () => undefined },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  const { createRoot } = await import("react-dom/client");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const anchorRef = createRef<HTMLButtonElement>();
  function Menu() {
    const [open, setOpen] = useState(false);
    return createElement("div", null,
      createElement("button", { ref: anchorRef, onClick: () => setOpen(true) }, "Menu"),
      createElement(AnchoredPopover, { open, onClose: () => setOpen(false), anchorRef, style: { background: "red" }, children: "Items" }));
  }
  try {
    await act(async () => root.render(createElement(Menu)));
    const panel = () => document.querySelector<HTMLElement>(".z-popup");
    await act(async () => anchorRef.current!.click());
    assert.equal(panel()?.style.position, "fixed");
    assert.equal(panel()?.style.background, "red");
    await act(async () => { window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    assert.ok(panel() === null, "Escape closes it");
    await act(async () => anchorRef.current!.click());
    await act(async () => { host.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event); });
    assert.ok(panel() === null, "an outside press closes it");
  } finally {
    await act(async () => root.unmount());
    await window.happyDOM.close();
  }
});
