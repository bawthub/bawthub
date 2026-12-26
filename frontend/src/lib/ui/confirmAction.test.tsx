import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { before } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/settings" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let confirmAction: typeof import("./confirmAction").confirmAction;
let ConfirmHost: typeof import("./confirmAction").ConfirmHost;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ confirmAction, ConfirmHost } = await import("./confirmAction"));
  ({ createRoot } = await import("react-dom/client"));
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
const focused = () => document.activeElement as HTMLElement | null;

async function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<ConfirmHost />));
  return async () => { await act(async () => root.unmount()); host.remove(); };
}
/** Boxed, so awaiting the opening does not wait for the answer. */
async function open(request: Parameters<typeof confirmAction>[0]) {
  const box: { answer?: Promise<boolean> } = {};
  await act(async () => { box.answer = confirmAction(request); });
  return box as { answer: Promise<boolean> };
}

test("asking with no host mounted fails instead of answering no", async () => {
  await assert.rejects(confirmAction({ title: "Delete?", confirmLabel: "Delete thing" }), /No <ConfirmHost \/>/);
});

test("main.tsx mounts the host outside the sign-in and user gates", () => {
  const main = readFileSync(join(import.meta.dirname, "..", "..", "main.tsx"), "utf8");
  assert.match(main, /<\/SignInGate>[\s\S]*<ConfirmHost \/>[\s\S]*<\/QueryClientProvider>/);
});

test("the question names its action, has Cancel focused, and closes once answered", async () => {
  const unmount = await mount();
  try {
    const yes = await open({ title: "Delete the host?", description: "The key stays on the host.", confirmLabel: "Delete host" });
    assert.match(document.body.textContent ?? "", /Delete the host\?.*The key stays on the host\./);
    assert.ok(focused() === button("Cancel"));
    await act(async () => button("Delete host")!.click());
    assert.equal(await yes.answer, true);
    assert.ok(!button("Delete host"));

    const no = await open({ title: "Cancel “Daily”?", confirmLabel: "Cancel schedule", cancelLabel: "Keep schedule" });
    assert.ok(focused() === button("Keep schedule"));
    await act(async () => button("Keep schedule")!.click());
    assert.equal(await no.answer, false);

    const escaped = await open({ title: "Delete it?", confirmLabel: "Delete it now" });
    await act(async () => {
      focused()!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
    });
    assert.equal(await escaped.answer, false);
  } finally { await unmount(); }
});

test("a typed phrase has the focus and holds the action back", async () => {
  const unmount = await mount();
  try {
    const { answer } = await open({ title: "Purge?", confirmLabel: "Purge", confirmPhrase: "purge alpha" });
    assert.equal(focused()?.tagName, "INPUT");
    assert.equal(button("Purge")!.disabled, true);
    await act(async () => button("Cancel")!.click());
    assert.equal(await answer, false);
  } finally { await unmount(); }
});

test("two questions are asked one after the other; unmounting cancels what is left", async () => {
  const unmount = await mount();
  const one = await open({ title: "First?", confirmLabel: "Do first" });
  const two = await open({ title: "Second?", confirmLabel: "Do second" });
  assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
  await act(async () => button("Do first")!.click());
  assert.equal(await one.answer, true);
  assert.ok(button("Do second"));
  await unmount();
  assert.equal(await two.answer, false);
});
