import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import type { ProviderUsage } from "@/app/chat/useUsage";
import ProviderBalanceControl from "./ProviderBalanceControl";
import { ConfirmHost } from "@/lib/ui/confirmAction";
import { useAppStore } from "@/lib/useAppStore";

const window = new Window({ url: "http://localhost/" }) as unknown as typeof globalThis.window;
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const provider: ProviderUsage = {
  provider: "sample_api", display_name: "Sample API", backend: null, kind: "balance",
  available: true, status: "ok", error: null, fetched_at: 100, cached: false, limits: [],
  balance_supported: true, manual_balance_supported: true,
  balance: { amount_usd: 0, remaining_usd: 0, used_usd: 0, as_of: 50, version: "v1",
    source: "bawt_recorded_estimate" },
};

async function mount(onSaved: () => void, shown = provider, isAdmin = true) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  client.setQueryData(["admin-access", useAppStore.getState().selectedUser], { isAdmin });
  await act(async () => root.render(<QueryClientProvider client={client}><ProviderBalanceControl provider={shown} onSaved={onSaved} /><ConfirmHost /></QueryClientProvider>));
  const input = host.querySelector("input")!;
  return {
    host, input,
    async submit(value: string) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
      await act(async () => {
        host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      });
    },
    async close() {
      await act(async () => root.unmount());
      client.clear();
      host.remove();
    },
  };
}

test("zero is a valid native input and submits a known balance; Clear still unsets it", async (t) => {
  const writes: { url: string; options: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    writes.push({ url, options });
    return new Response("{}", { status: 200 });
  });
  let refreshes = 0;
  const control = await mount(() => { refreshes++; });
  try {
    assert.equal(control.input.value, "0.00");
    await control.submit("0");
    assert.equal(writes.length, 1);
    assert.match(writes[0].url, /\/sample_api\/balance$/);
    assert.equal(writes[0].options.method, "PUT");
    assert.deepEqual(JSON.parse(writes[0].options.body as string), { credits: [{ amount_usd: 0, expires_at: null }],
      expected: "v1" });
    assert.equal(refreshes, 1);
    assert.match(control.host.textContent ?? "", /Balance saved/);
    const clear = [...control.host.querySelectorAll("button")].find((button) => button.textContent === "Clear")!;
    await act(async () => clear.click());
    assert.equal(writes.length, 1, "Clear asks first");
    const remove = [...document.querySelectorAll("button")].find((button) => button.textContent === "Remove estimate")!;
    await act(async () => remove.click());
    assert.equal(writes.length, 2);
    assert.equal(writes[1].options.method, "DELETE");
    assert.equal(writes[1].options.body, undefined);
    assert.equal(refreshes, 2);
  } finally {
    await control.close();
  }
});

test("blank, negative and non-finite submissions never become zero writes", async (t) => {
  let writes = 0;
  t.mock.method(globalThis, "fetch", async () => { writes++; return new Response("{}"); });
  const control = await mount(() => assert.fail("invalid balance must not refresh"));
  try {
    for (const value of ["", "-1", "NaN", "Infinity"]) {
      await control.submit(value);
      assert.equal(writes, 0, value);
      assert.match(control.host.querySelector('[role="alert"]')?.textContent ?? "", /Check the amount in USD/);
    }
  } finally {
    await control.close();
  }
});

test("someone who isn't an admin can refresh the provider's own credit, but not set an estimate", async () => {
  const manual = await mount(() => {}, provider, false);
  assert.equal(manual.host.querySelectorAll("input, button").length, 0);
  assert.match(manual.host.textContent ?? "", /Only an admin can set this balance/);
  await manual.close();

  let refreshes = 0;
  const reported = await mount(() => { refreshes++; }, { ...provider, balance: { ...provider.balance!, source: "provider_reported" } }, false);
  try {
    const refresh = reported.host.querySelector("button")!;
    assert.equal(refresh.textContent, "Refresh balance");
    await act(async () => refresh.click());
    assert.equal(refreshes, 1);
  } finally {
    await reported.close();
  }
});
