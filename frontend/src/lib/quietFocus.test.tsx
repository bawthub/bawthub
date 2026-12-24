import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useEffect, useRef, useState } from "react";
import { Window } from "happy-dom";
import { installQuietFocus, QUIET_FOCUS_ATTRIBUTE } from "./quietFocus";
import { useFocusTrap } from "../app/diffs/useFocusTrap";
import { PopupShell } from "./ui/PopupShell";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
installQuietFocus(document);

function Trapped({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  // As DiffOverlay does, after the trap has recorded the opener.
  useEffect(() => ref.current?.querySelector("input")?.focus(), []);
  return <div ref={ref}><input /><button data-close onClick={onClose}>Close</button></div>;
}

function Fixture({ shell }: { shell: boolean }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <>
    <button data-opener onClick={() => setOpen(true)}>Open</button>
    {open && (shell
      ? <PopupShell label="Popup" onClose={close}><input /><button data-close onClick={close}>Close</button></PopupShell>
      : <Trapped onClose={close} />)}
  </>;
}

const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const key = (target: Element, name: string) =>
  target.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }) as unknown as Event);
const click = (target: HTMLElement, detail: number) => {
  if (detail) target.dispatchEvent(new window.Event("pointerdown", { bubbles: true }) as unknown as Event);
  target.focus();
  target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail }) as unknown as Event);
};
const quiet = () => find("[data-opener]").hasAttribute(QUIET_FOCUS_ATTRIBUTE);

for (const shell of [false, true]) {
  test(`${shell ? "PopupShell" : "useFocusTrap"}: a clicked opener gets focus back without a ring, a keyboard one with it`, async () => {
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<Fixture shell={shell} />));
    const opener = find("[data-opener]");
    const closeWith = async (how: "keys" | "mouse") => {
      assert.equal(opener.hasAttribute(QUIET_FOCUS_ATTRIBUTE), false, "blurred while the popup is open");
      await act(async () => {
        if (how === "keys") key(find("input"), "Escape");
        click(find("[data-close]"), how === "keys" ? 0 : 1);
      });
      assert.ok(document.activeElement === opener, "focus still returns to the opener");
    };

    for (const how of ["keys", "mouse"] as const) {
      await act(async () => click(opener, 1));
      await closeWith(how);
      assert.equal(quiet(), true, `clicked, closed with ${how}`);
    }

    // Enter on the same button makes it a keyboard opener again.
    await act(async () => { key(opener, "Enter"); click(opener, 0); });
    await closeWith("keys");
    assert.equal(quiet(), false, "opened with Enter, closed with a key");

    await act(async () => root.unmount());
    host.remove();
  });
}

test("Tab back to a clicked button shows the ring; Esc on it does not; clicking a tabbed one hides it", () => {
  const button = document.createElement("button"), other = document.createElement("button"), field = document.createElement("input");
  document.body.append(button, other, field);
  const isQuiet = () => button.hasAttribute(QUIET_FOCUS_ATTRIBUTE);
  click(button, 1);
  key(button, "Escape");
  assert.equal(isQuiet(), true, "Esc with the button focused");
  key(button, "Tab");
  other.focus();
  key(other, "Tab");
  button.focus();
  assert.equal(isQuiet(), false, "reached with Tab");
  click(button, 1);
  assert.equal(isQuiet(), true, "clicked while tabbed to");
  click(field, 1);
  assert.equal(field.hasAttribute(QUIET_FOCUS_ATTRIBUTE), false, "text fields keep their ring");
});
