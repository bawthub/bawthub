import assert from "node:assert/strict";
import test, { after } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const window = new Window({ url: "http://localhost/tasks/usage", width: 390, height: 844 });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  fetch: { configurable: true, value: async () => Response.json({}) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

/** The date pair sits at 194–488px of a 390px row, as on a phone. */
async function mount(search: string) {
  const { createRoot } = await import("react-dom/client");
  const { default: RetroControls } = await import("./RetroControls");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const proto = window.HTMLElement.prototype;
  const rect = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function (this: HTMLElement) {
    const row = this.closest?.("[data-page-header-row]");
    const pair = row && row !== this && this.querySelectorAll('input[type="date"]').length === 2;
    const left = pair ? 194 - row.scrollLeft : 0;
    const width = pair ? 294 : 390;
    return { left, right: left + width, width, top: 0, bottom: 0, height: 0, x: left, y: 0 };
  } as unknown as typeof rect;
  Object.defineProperty(proto, "clientWidth", { configurable: true, get: () => 390 });
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/tasks/usage${search}`]}>
        <div data-page-header-row><RetroControls /></div>
      </MemoryRouter>
    </QueryClientProvider>,
  ));
  return {
    row: host.querySelector<HTMLElement>("[data-page-header-row]")!,
    dates: () => host.querySelectorAll('input[type="date"]').length,
    async pick(label: string) {
      await act(async () => host.querySelector<HTMLElement>('[role="combobox"]')!.click());
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === label);
      assert.ok(option, label);
      await act(async () => option.click());
    },
    async close() {
      await act(async () => root.unmount());
      host.remove(); client.clear(); proto.getBoundingClientRect = rect;
    },
  };
}

test("picking Custom range scrolls the row until both dates show", async () => {
  const ui = await mount("");
  try {
    assert.equal(ui.dates(), 0);
    await ui.pick("Custom range");
    assert.equal(ui.dates(), 2);
    assert.equal(ui.row.scrollLeft, 118, "both dates and the edge fade fit");
  } finally { await ui.close(); }
});

test("opening a saved custom range leaves the row at its start", async () => {
  const ui = await mount("?from=2026-01-05&to=2026-01-11&range=custom");
  try {
    assert.equal(ui.dates(), 2);
    assert.equal(ui.row.scrollLeft, 0);
  } finally { await ui.close(); }
});

test("stepping back from Last 24 hours names the earlier window and leaves a way back", async () => {
  const ui = await mount("?range=24h");
  const picker = () => ui.row.querySelector('[role="combobox"]')!.textContent;
  try {
    assert.equal(picker(), "Last 24 hours");
    assert.equal(ui.dates(), 0);
    await act(async () => ui.row.querySelector<HTMLElement>('[aria-label="Previous 24 hours"]')!.click());
    assert.equal(picker(), "Earlier 24 hours");
    await ui.pick("Last 24 hours");
    assert.equal(picker(), "Last 24 hours");
  } finally { await ui.close(); }
});
