import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import React, { act } from "react";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let admin = true;
let refuse = false;
let backend: string | null = "codex";
const writes: unknown[] = [];
const toasts: string[] = [];
const write = async (value: unknown) => { if (refuse) throw new Error("settings unavailable"); writes.push(value); };
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: { agent_backend: backend, endpoint_id: 7 } }) } });
mock.module("@/lib/useIsAdmin", { namedExports: { useIsAdmin: () => admin, ADMIN_ONLY_SHORT: "Admin only" } });
mock.module("@/lib/notifications/notify", { namedExports: { notify: { error: (text: string) => toasts.push(text) } } });
mock.module("@/app/tools/api", { namedExports: { toolsApi: {
  setRuntimeSetting: (_scope: string, key: string, value: unknown, slug: string) => write([slug, key, value]),
  deleteRuntimeSetting: (_scope: string, key: string, slug: string) => write([slug, key, "removed"]),
} } });

let mods: [typeof import("./CompactSizeControl"), typeof import("@/app/models/useModelEndpoints"),
  typeof import("@/app/models/endpointOptions"), typeof import("react-dom/client"),
  typeof import("@/app/(app)/(dashboard)/tools/bots/_lib/compactSize")];
before(async () => {
  mods = await Promise.all([import("./CompactSizeControl"), import("@/app/models/useModelEndpoints"),
    import("@/app/models/endpointOptions"), import("react-dom/client"), import("@/app/(app)/(dashboard)/tools/bots/_lib/compactSize")]);
});
beforeEach(() => { admin = true; refuse = false; backend = "codex"; writes.length = 0; toasts.length = 0; });

function mount(stored?: number) {
  const [{ default: Control }, { modelEndpointsQueryKey }, { endpointScopeFor }, { createRoot }] = mods;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity, retry: false } } });
  client.setQueryData(modelEndpointsQueryKey(endpointScopeFor(backend)), [{ id: 7, default_context_window: 400_000, compact_threshold: 250_000 }]);
  client.setQueryData(["runtime-settings", "bot", "sample"], { settings: stored === undefined ? [] : [{ key: "agent_compact_size", value: stored }] });
  client.setQueryData(["runtime-settings", "global"], { settings: [] });
  client.setQueryData(["config-schema"], { settings: {} });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(<QueryClientProvider client={client}><Control botSlug="sample" /></QueryClientProvider>));
  const input = () => host.querySelector("input")!;
  return {
    host, input, client,
    type: (value: string) => act(async () => {
      input().focus();
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input(), value);
      input().dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    }),
    leave: () => act(async () => { input().blur(); }),
    close: () => act(async () => { root.unmount(); }),
  };
}

test("a size is saved on leaving the field, 0 is stored, and blank removes it", async () => {
  const row = mount();
  assert.equal(row.input().placeholder, "250,000");
  assert.match(row.host.textContent!, /model’s setting \(250,000 tokens\)/);
  await row.type("300,000");
  assert.deepEqual(writes, [], "nothing is saved while typing");
  await row.leave();
  await row.type("0");
  await row.leave();
  assert.equal(row.input().value, "0");
  await row.type("");
  await row.leave();
  assert.deepEqual(writes, [300_000, 0, "removed"].map((value) => ["sample", "agent_compact_size", value]));
  await row.close();
  assert.equal(writes.length, 3, "closing saves nothing twice");
});

test("a size that can't work says why and is never saved", async () => {
  const row = mount(300_000);
  await row.type("500000");
  await row.leave();
  assert.match(row.host.textContent!, /This model holds up to 400,000 tokens\./);
  await row.close();
  assert.deepEqual(writes, []);
  assert.deepEqual(toasts, ["Couldn't save the compact size: This model holds up to 400,000 tokens."]);
});

test("a malformed size is kept, refused and never saved as another size or a clear", async () => {
  for (const pasted of ["25,000.0", "300000.5", "25,00,000", "-300000", "3e5", "abc"]) {
    toasts.length = 0;
    const row = mount(300_000);
    await row.type(pasted);
    await row.leave();
    assert.equal(row.input().value, pasted);
    assert.equal(row.input().getAttribute("aria-invalid"), "true");
    assert.match(row.host.textContent!, /Enter a whole number of tokens, such as 250,000\./);
    await row.close();
    assert.deepEqual(writes, [], pasted);
    assert.deepEqual(toasts, ["Couldn't save the compact size: Enter a whole number of tokens, such as 250,000."]);
  }
  const closing = mount(300_000);
  await closing.type("25,000.0");
  await closing.close();
  assert.deepEqual(writes, [], "closing without leaving the field");
});

test("closing the menu saves a size still being typed", async () => {
  const row = mount();
  await row.type("300000");
  await row.close();
  assert.deepEqual(writes, [["sample", "agent_compact_size", 300_000]]);
});

test("a refused save says so and shows the saved size again", async () => {
  const row = mount(300_000);
  refuse = true;
  await row.type("200000");
  await row.leave();
  assert.deepEqual(toasts, ["Couldn't save the compact size: settings unavailable"]);
  assert.equal(row.input().value, "300000");
  await row.close();
});

test("someone who isn't an admin is told the size is admin-only, and a chat bot has no row", async () => {
  admin = false;
  const row = mount(300_000);
  assert.ok(!row.host.querySelector("input"));
  assert.equal(row.host.textContent, "Compact sizeAdmin only");
  await row.close();
  backend = null;
  const chat = mount();
  assert.equal(chat.host.textContent, "");
  await chat.close();
});

test("an open bot editor follows a size saved in the menu, but keeps one being typed", () => {
  const { withSavedCompactSize } = mods[4];
  const form = (agent_compact_size: string) => ({ name: "Sample", agent_compact_size }) as Parameters<typeof withSavedCompactSize>[0];
  assert.deepEqual(withSavedCompactSize(form(""), form(""), "300000"), { form: form("300000"), baseline: form("300000") });
  assert.deepEqual(withSavedCompactSize(form("150000"), form(""), "300000"), { form: form("150000"), baseline: form("300000") });
});
