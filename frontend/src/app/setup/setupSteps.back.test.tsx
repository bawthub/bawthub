// The browser's and the phone's Back button inside Setup.
import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import React, { act, useEffect, useState } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Window } from "happy-dom";
import type { MainStep } from "./wizardSteps";

const win = new Window({ url: "http://localhost/before" });
for (const [name, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, localStorage: win.localStorage,
  HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node,
  ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, name, { configurable: true, value });

let createRoot: typeof import("react-dom/client").createRoot;
let Guards: typeof import("@/lib/navigationGuard").NavigationGuards;
let PopupShell: typeof import("@/lib/ui/PopupShell").PopupShell;
let steps: typeof import("./useSetupSteps");
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ NavigationGuards: Guards } = await import("@/lib/navigationGuard"));
  ({ PopupShell } = await import("@/lib/ui/PopupShell"));
  steps = await import("./useSetupSteps");
});

const KEY = "bawthub-setup-step";
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const step = async (run: () => void) => { await act(async () => run()); await settle(); };
const back = () => step(() => window.history.back());
const forward = () => step(() => window.history.forward());

let setup: ReturnType<typeof steps.useSetupSteps>;
let hold: (on: boolean) => void;
let openDialog: () => void;

function Setup({ startAt }: { startAt: MainStep | null }) {
  const current = steps.useSetupSteps(startAt);
  const [held, setHeld] = useState(false);
  const [dialog, setDialog] = useState(false);
  steps.useHoldBack(held && !current.leaving);
  useEffect(() => { setup = current; hold = setHeld; openDialog = () => setDialog(true); }, [current]);
  return <>{current.step}{dialog && <PopupShell label="Pick" onClose={() => setDialog(false)}><b>+dialog</b></PopupShell>}</>;
}

/** Setup in a tab: its first page, or one opened from another. */
async function mount(t: TestContext, { stored, startAt = null, first = false, entry }: { stored?: MainStep; entry?: MainStep; startAt?: MainStep | null; first?: boolean } = {}) {
  if (stored) window.localStorage.setItem(KEY, stored);
  if (first) window.history.replaceState({ idx: 0, key: "one", usr: null }, "", "/setup");
  else {
    window.history.replaceState({ idx: 0, key: "one", usr: null }, "", "/before");
    window.history.pushState({ idx: 1, key: "two", usr: entry ? { setupStep: entry } : null }, "", "/setup");
  }
  const host = document.createElement("div");
  document.body.append(host);
  let root = createRoot(host);
  const render = () => act(async () => root.render(
    <BrowserRouter><Guards><Routes>
      <Route path="/setup" element={<Setup startAt={startAt} />} />
      <Route path="*" element={<>elsewhere</>} />
    </Routes></Guards></BrowserRouter>));
  await render();
  await settle();
  t.after(async () => { await act(async () => root.unmount()); await settle(); host.remove(); window.localStorage.clear(); });
  return {
    text: () => host.textContent,
    dialog: () => document.body.textContent?.includes("+dialog"),
    reload: async () => { await act(async () => root.unmount()); await settle(); root = createRoot(host); await render(); await settle(); },
  };
}

test("Back and Forward move one step at a time, and Back on the first step leaves", async (t) => {
  const page = await mount(t);
  assert.equal(page.text(), "connect");
  await step(() => setup.goToStep("bots"));
  await step(() => setup.goToStep("backup-key"));
  await step(() => setup.goToStep("first-job"));
  await back();
  assert.equal(page.text(), "backup-key");
  await back();
  assert.equal(page.text(), "bots");
  assert.equal(window.localStorage.getItem(KEY), "bots");
  await back();
  assert.equal(page.text(), "connect");
  await forward();
  assert.equal(page.text(), "bots");
  await page.reload();
  assert.equal(page.text(), "bots", "a reload stays on the step");
  await forward();
  await forward();
  assert.equal(page.text(), "first-job");
  await step(() => setup.goToStep("connect"));
  assert.equal(page.text(), "connect", "Setup's own links go back over the same steps");
  await back();
  assert.equal(window.location.pathname, "/before");
});

test("pressing Continue or Back twice moves one step", async (t) => {
  const page = await mount(t);
  await step(() => { setup.goToStep("bots"); setup.goToStep("bots"); });
  assert.equal(page.text(), "bots");
  await step(() => { setup.goToStep("connect"); setup.goToStep("connect"); });
  assert.equal(page.text(), "connect");
  await back();
  assert.equal(window.location.pathname, "/before");
});

test("a Setup picked up again in a new tab still goes back through its steps", async (t) => {
  const page = await mount(t, { stored: "bots", startAt: "first-job", first: true });
  assert.equal(page.text(), "first-job");
  await back();
  assert.equal(page.text(), "backup-key");
  await back();
  assert.equal(page.text(), "bots");
  await back();
  assert.equal(page.text(), "connect");
});

for (const at of ["connect", "bots"] as const) test(`Back closes a dialog over ${at} first`, async (t) => {
  const page = await mount(t, { stored: at, first: true });
  for (let round = 0; round < 2; round++) {
    await step(() => openDialog());
    assert.ok(page.dialog());
    await back();
    assert.ok(!page.dialog());
    assert.equal(page.text(), at);
  }
  if (at === "bots") { await back(); assert.equal(page.text(), "connect"); }
});

test("Back waits while bots are being created; finishing leaves no step behind", async (t) => {
  const page = await mount(t, { stored: "first-job" });
  await step(() => hold(true));
  await back();
  assert.equal(page.text(), "first-job");
  await step(() => { window.localStorage.clear(); setup.leaveSetup("/start"); });
  assert.equal(window.location.pathname, "/start");
  assert.equal(page.text(), "elsewhere");
  await back();
  assert.equal(window.location.pathname, "/before");
});

// happy-dom drops the entries ahead when one is replaced, so this starts on the one Forward would reach.
test("a step left ahead of a finished Setup doesn't reopen it", async (t) => {
  await mount(t, { entry: "bots" });
  assert.equal(window.location.pathname, "/");
  assert.equal(window.localStorage.getItem(KEY), null);
});
