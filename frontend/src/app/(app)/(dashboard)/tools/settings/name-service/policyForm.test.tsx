import assert from "node:assert/strict";
import test, { after, mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/settings/name-service" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let policy = { blocked: ["bank"], reserved: ["family"], disclaimer: "Public." };
const saves: unknown[] = [];
mock.module("@/lib/opsApi", { namedExports: {
  ApiError: class extends Error {},
  requestApi: async (path: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      ({ policy } = JSON.parse(String(init.body)));
      saves.push(policy);
      return {};
    }
    return { connected: true, url: "https://names.example.com", policy,
      list: { suffix: "example.com", enrollment: "open", capacity: 10, count: 0, names: [] } };
  },
} });
mock.module("../_components/SectionHeader", { defaultExport: () => null });
mock.module("@/lib/notifications/liveRefresh", { namedExports: { useLiveRefresh: () => {} } });
mock.module("@/lib/notifications/notify", { namedExports: { notify: { success: () => {}, error: () => {} } } });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
let cleanup = async () => {};
after(() => cleanup());

test("rules changed elsewhere neither wipe unsaved text nor get undone by saving it", async () => {
  const [{ createRoot }, { default: Page }] = await Promise.all([import("react-dom/client"), import("./page")]);
  const host = window.document.createElement("div");
  window.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const client = new QueryClient();
  cleanup = async () => { await act(async () => root.unmount()); client.clear(); };
  await act(async () => root.render(<QueryClientProvider client={client}><Page /></QueryClientProvider>));
  await settle();
  const boxes = () => [...host.querySelectorAll("textarea")] as unknown as HTMLTextAreaElement[];
  const save = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Save rules")!;

  await act(async () => {
    const el = boxes()[0];
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, "bank\nlogin");
    el.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  policy = { ...policy, reserved: ["family", "home"] }; // another window
  await act(async () => { await client.invalidateQueries(); });
  await settle();
  assert.deepEqual(boxes().map((b) => b.value), ["bank\nlogin", "family\nhome", "Public."]);

  await act(async () => save().click());
  await settle();
  assert.deepEqual(saves, [{ blocked: ["bank", "login"], reserved: ["family", "home"], disclaimer: "Public." }]);
  assert.equal(save().disabled, true);
});
