import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import PromptModal from "./PromptModal";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

async function mount() {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let closes = 0;
  await act(async () => root.render(
    <PromptModal title="Memory extract" description="memory.extract" onClose={() => { closes += 1; }} footer={<button type="button">Save</button>}>
      <p>Editor body</p>
    </PromptModal>,
  ));
  return { root, closes: () => closes };
}

test("prompt editor uses the content-fit shell at every viewport width", async () => {
  const { root } = await mount();
  const panel = document.querySelector<HTMLElement>('[role="dialog"]');
  assert.ok(panel);
  assert.equal(panel.dataset.popupKind, "prompt-editor");
  assert.equal(panel.getAttribute("aria-labelledby"), "prompt-modal-title");
  assert.equal(document.getElementById("prompt-modal-title")?.textContent, "Memory extract");
  assert.ok(panel.parentElement?.parentElement === document.body, "the frame escapes routed panes");
  for (const cls of ["w-max", "max-w-full", "max-h-full", "pt-[env(safe-area-inset-top)]"]) {
    assert.ok(panel.classList.contains(cls), cls);
  }
  assert.ok(panel.querySelector(".overflow-y-auto")?.textContent?.includes("Editor body"), "body scrolls");
  assert.ok(panel.querySelector("footer")?.textContent?.includes("Save"), "footer stays outside the scroller");
  assert.equal(document.body.style.overflow, "hidden");
  await act(async () => root.unmount());
  assert.equal(document.body.style.overflow, "");
});

test("Escape, backdrop and close button all route through onClose", async () => {
  const { root, closes } = await mount();
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.equal(closes(), 1);
  const backdrop = document.querySelector<HTMLElement>('[role="dialog"]')?.parentElement;
  assert.ok(backdrop);
  await act(async () => {
    backdrop.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }) as unknown as Event);
    backdrop.dispatchEvent(new window.MouseEvent("click", { bubbles: true }) as unknown as Event);
  });
  assert.equal(closes(), 2);
  const close = document.querySelector<HTMLButtonElement>('button[aria-label="Close Memory extract"]');
  assert.ok(close);
  await act(async () => close.click());
  assert.equal(closes(), 3);
  await act(async () => root.unmount());
});
