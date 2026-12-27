// TASK-4434: whether bots may change admin settings is an admin-only read.
// Someone who isn't an admin gets a plain note, not a refusal to retry.
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/ops/approvals" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  Event: { configurable: true, value: window.Event },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let resync: (event: { reason: string }) => void = () => {};
mock.module("@/lib/appResync", { namedExports: { useAppResync: (run: typeof resync) => { resync = run; } } });
mock.module("@/lib/bots/useBotIcon", { namedExports: { useBotIcon: () => () => null } });

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

/** Opens the box, presses Refresh, then wakes the app; returns the reads made and what it shows. */
async function open(t: { mock: typeof mock }, admin: () => Response, access: () => Response) {
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    if (String(url).includes("/api/admin-access")) return admin();
    assert.match(String(url), /\/admin\/bot-admin-access/);
    reads += 1;
    return access();
  });
  const { default: BotAdminAccess } = await import("./BotAdminAccess");
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient();
  const host = document.createElement("div");
  const root = createRoot(host);
  const show = (presses: number) => act(async () => root.render(
    <QueryClientProvider client={client}><BotAdminAccess refreshPresses={presses} /></QueryClientProvider>));
  try {
    await show(0); await settle();
    const opened = reads;
    await show(1); await settle();
    const refreshed = reads;
    await act(async () => resync({ reason: "wake" })); await settle();
    const box = host.querySelector("input");
    const control: string = box ? (box.checked ? "on" : "off") : "none";
    return { reads: [opened, refreshed, reads].join(), text: String(host.textContent), control };
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
}
const on = () => Response.json({ enabled: true, recent: [] });
const refused = () => Response.json({ detail: "Only an admin can do this." }, { status: 403 });

test("someone who isn't an admin never asks, and is told only an admin can change it", async (t) => {
  const { reads, text, control } = await open(t, () => Response.json({ isAdmin: false }), refused);
  assert.equal(reads, "0,0,0");
  assert.match(text, /Let bots change admin settings.*Only an admin can change this\./);
  assert.doesNotMatch(text, /Refresh|Checking|Can't tell/);
  assert.equal(control, "none");
});

test("an admin still gets the switch, reloaded by Refresh and a wake", async (t) => {
  const { reads, text, control } = await open(t, () => Response.json({ isAdmin: true }), on);
  assert.equal(reads, "1,2,3");
  assert.equal(control, "on");
  assert.doesNotMatch(text, /Only an admin/);
});

test("an admin still sees why the read failed, and can retry", async (t) => {
  const { text } = await open(t, () => Response.json({ isAdmin: true }), () => Response.json({ detail: "Down" }, { status: 503 }));
  assert.match(text, /Can't tell whether this is on: Down\. Press Refresh to try again\./);
});

test("a failed admin check still loads the switch", async (t) => {
  const { reads, control } = await open(t, () => Response.json({ error: "down" }, { status: 503 }), on);
  assert.equal(reads, "1,2,3");
  assert.equal(control, "on");
});
