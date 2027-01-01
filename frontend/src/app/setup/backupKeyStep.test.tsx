/** TASK-5096: Setup doesn't go on until the recovery file is saved, and the server's refusal leads back to it. */
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { providersApi } from "../providers/useProviders";

const window = new Window({ url: "http://localhost/setup" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
window.HTMLAnchorElement.prototype.click = () => {}; // a browser download, which the page never sees

const PENDING_LINEUP = "bawthub-setup-pending-lineup";
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); }); };

type Key = { available: boolean; canDownload: boolean; reason: string | null; confirmedAt: string | null; required: boolean };
const unsaved: Key = { available: true, canDownload: true, reason: null, confirmedAt: null, required: true };

let mocked = false;
async function open(t: test.TestContext, { step, key = () => Response.json(unsaved) }: { step: string; key?: () => Response }) {
  const { createRoot } = await import("react-dom/client");
  if (!mocked) test.mock.module("../AppEventStream", { defaultExport: () => null });
  mocked = true;
  const { default: SetupPage } = await import("./page");
  t.mock.method(providersApi, "list", async () => []);
  window.localStorage.setItem("bawthub-setup-step", step);
  const created: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, "http://localhost");
    switch (pathname) {
      case "/api/backup-key": return key();
      case "/api/backup-key/download": return new Response("sample", { headers: { "X-Backup-Key-Download": "one-use" } });
      case "/api/backup-key/confirm": return Response.json({ confirmedAt: "2026-01-02T12:00:00Z" });
      case "/api/chat/bots": return Response.json({ data: [] });
      case "/api/chat/proxy/v1/profiles": return Response.json({ profiles: [{ entity_id: "owner" }] });
      case "/api/chat/proxy/v1/setup/agent-runtime": return Response.json({ ready: true });
      case "/api/chat/proxy/v1/models/catalog/access-paths": return Response.json({ access_paths: [] });
      case "/api/chat/proxy/v1/models/catalog/endpoints": return Response.json({ endpoints: [] });
      case "/api/chat/proxy/v1/settings": return Response.json({ settings: [] });
      case "/api/chat/proxy/v1/setup/connection": return Response.json({ chosen: null });
      case "/api/chat/proxy/v1/setup/bot-presets":
        if (init?.method !== "POST") return Response.json({ packs: [], selection: [], stored: true, coordinator_required: false, plan: [] });
        created.push(String(init.body));
        return Response.json({ error: "Save the recovery file first.", detail: "Save the recovery file first.", code: "backup_key_not_saved" }, { status: 409 });
      default: return Response.json({});
    }
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    window.localStorage.clear();
  });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><SetupPage /></MemoryRouter></QueryClientProvider>));
  await settle();
  const button = (label: string) => [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
  return {
    created, button,
    text: () => host.textContent ?? "",
    tap: async (label: string) => {
      const found = button(label);
      assert.ok(found && !found.disabled, `${label} can be pressed`);
      await act(async () => found.click());
      await settle();
    },
  };
}

test("Continue opens once the file is downloaded and said to be saved", async (t) => {
  const ui = await open(t, { step: "backup-key" });
  assert.match(ui.text(), /Step 3 of 4.*Save your recovery file/);
  assert.match(ui.text(), /Save the recovery file to go on/);
  assert.equal(ui.button("Continue")?.disabled, true);
  await ui.tap("Download the recovery file");
  assert.equal(ui.button("Continue")?.disabled, true, "downloading alone isn't enough");
  await ui.tap("I’ve saved it somewhere safe");
  assert.equal(ui.button("Continue")?.disabled, false);
});

test("a failed check holds Setup until a retry answers", async (t) => {
  let up = false;
  const ui = await open(t, { step: "backup-key", key: () => up ? Response.json({ ...unsaved, required: false, canDownload: false, reason: "Run the sample command in a terminal." }) : Response.json({ error: "BawtHub isn't answering." }, { status: 503 }) });
  assert.match(ui.text(), /BawtHub isn't answering/);
  assert.equal(ui.button("Continue")?.disabled, true);
  up = true;
  await ui.tap("Try again");
  assert.match(ui.text(), /Run the sample command in a terminal/);
  assert.equal(ui.button("Continue")?.disabled, false, "where it can't be saved here, the owner goes on");
});

test("the last step can't be finished around an unsaved file", async (t) => {
  const ui = await open(t, { step: "first-job" });
  assert.equal(ui.button("Finish setup")?.disabled, true);
});

test("a lineup the server refuses without the file goes back to it, and nothing stays pending", async (t) => {
  window.localStorage.setItem(PENDING_LINEUP, JSON.stringify({ slug: null, mode: "presets", selection: ["sample/helper"] }));
  const ui = await open(t, { step: "first-job" });
  await ui.tap("Retry selected bots");
  assert.equal(ui.created.length, 1);
  assert.match(ui.text(), /Step 3 of 4.*Save your recovery file/);
  assert.equal(window.localStorage.getItem(PENDING_LINEUP), null);
  assert.equal(ui.button("Continue")?.disabled, true);
});
