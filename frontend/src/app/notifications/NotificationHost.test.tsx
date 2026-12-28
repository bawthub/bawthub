/** TASK-4562: screen readers hear a new notice, and stop finding it once its banner has gone. */
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach, mock } from "node:test";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { notify } from "@/lib/notifications/notify";
import { setBotMessages } from "@/lib/notifications/botMessages";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { emitAppEvent } from "@/lib/appEvents";

Object.assign(globalThis, {
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  getComputedStyle: win.getComputedStyle.bind(win), Event: win.Event, Node: win.Node, Element: win.Element,
});
mock.module("@/lib/preferences", { namedExports: { usePreferences: () => ({ get: (_: string, fallback: unknown) => fallback, set() {} }) } });
mock.module("./NotificationTicker", { defaultExport: () => null });
mock.module("./NotificationFeed", { defaultExport: () => null });

const store = useNotificationStore;
const relay = { from: "sample-a", to: "sample-b", phase: "sent" } as never;
let root: Root;

beforeEach(async () => {
  const { default: Host } = await import("./NotificationHost");
  const { createRoot } = await import("react-dom/client");
  store.getState().clear();
  setBotMessages(true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<Host />));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; });

const does = (run: () => unknown) => act(async () => { run(); });
/** What the live line says: null when live events aren't on screen. */
const line = () => document.querySelector("[role=status]")?.textContent ?? null;
const openPanel = () => does(() => emitAppEvent("app:open-event-log"));

for (const panel of ["closed", "open"]) {
  const gone: Record<string, (id: string) => void> = {
    "its id is dismissed": (id) => notify.dismiss(id),
    "it expires": () => store.getState().expire(Date.now() + 60_000),
  };
  for (const [how, go] of Object.entries(gone)) {
    test(`panel ${panel}: the line empties when ${how}, and the older notice isn't read again`, async () => {
      if (panel === "open") await openPanel();
      await does(() => notify.error("Still here", { durationMs: null }));
      assert.equal(line(), "Still here");
      let id = "";
      await does(() => { id = notify.error("Tap End to try again.", { title: "Call" }); });
      assert.equal(line(), "Call. Tap End to try again.");
      await does(() => go(id));
      assert.equal(line(), "");
      assert.equal(store.getState().history.length, 2, "Events keeps both");
      await does(() => notify.info("New"));
      assert.equal(line(), "New");
    });
  }
}

test("the same notice coming back is read again", async () => {
  await does(() => notify.info("Other", { durationMs: null }));
  let id = "";
  await does(() => { id = notify.error("Failed", { dedupeKey: "k" }); });
  await does(() => notify.dismiss(id));
  assert.equal(line(), "");
  await does(() => notify.error("Failed", { dedupeKey: "k" }));
  assert.equal(line(), "Failed");
});

test("dismissing another notice leaves the newest one", async () => {
  let id = "";
  await does(() => { id = notify.info("Old", { durationMs: null }); });
  await does(() => notify.info("Newest", { durationMs: null }));
  await does(() => notify.dismiss(id));
  assert.equal(line(), "Newest");
});

test("an event without a banner is still read while live events show", async () => {
  await does(() => notify.info("Other", { durationMs: null }));
  await does(() => notify.info("Job finished", { historyOnly: true }));
  assert.equal(line(), "Job finished");
});

test("opening the panel doesn't bring back what has gone", async () => {
  await does(() => notify.dismiss(notify.error("Gone")));
  assert.equal(line(), null);
  await openPanel();
  assert.equal(line(), "");
});

test("hidden bot messages are never read, nor read late", async () => {
  await does(() => notify.info("Visible", { durationMs: null }));
  await does(() => setBotMessages(false));
  await does(() => notify.info("Bot to bot", { relay }));
  assert.equal(line(), "Visible");
  await does(() => setBotMessages(true));
  assert.equal(line(), "Visible");
  await does(() => notify.info("Next bot message", { relay }));
  assert.equal(line(), "Next bot message");
  await does(() => setBotMessages(false));
  assert.equal(line(), "", "and the older notice isn't read again");
});
