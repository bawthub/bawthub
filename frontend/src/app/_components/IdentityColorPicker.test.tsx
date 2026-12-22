import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import IdentityColorPicker from "./IdentityColorPicker";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

/** Renders the picker; `reported()` is the host's pending color (null = no unsaved change). */
async function mount(value: string | null) {
  const { createRoot } = await import("react-dom/client");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(["bot-colors"], []);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let pending: string | null = null;
  const render = (key: number) => act(async () => root.render(
    <QueryClientProvider client={client}>
      <IdentityColorPicker key={key} value={value} onChange={(color) => { pending = color; }} />
    </QueryClientProvider>,
  ));
  await render(0);
  return {
    reported: () => pending,
    pick: (label: string) => act(async () => {
      const preset = container.querySelector<HTMLButtonElement>(`button[role="radio"][aria-label="${label}"]`);
      assert.ok(preset, `preset ${label} is rendered`);
      preset.click();
    }),
    // The host discards by clearing its pending color and remounting the picker.
    discard: async () => { pending = null; await render(1); },
    unmount: () => act(async () => { root.unmount(); client.clear(); container.remove(); }),
  };
}

for (const [name, value] of [["unset", null], ["unknown", "not-a-preset"], ["a preset", "teal"], ["a hex", "#3a3f4a"]] as const) {
  test(`opening a record whose color is ${name} reports no change; a pick does, and discard clears it`, async () => {
    const picker = await mount(value);
    assert.equal(picker.reported(), null);
    await picker.pick("Cyan");
    assert.equal(picker.reported(), "cyan");
    await picker.discard();
    assert.equal(picker.reported(), null);
    await picker.unmount();
  });
}

test("picking the saved color again is not a change, and the placeholder color can be picked", async () => {
  const saved = await mount("teal");
  await saved.pick("Cyan");
  await saved.pick("Teal");
  assert.equal(saved.reported(), null);
  await saved.unmount();
  const unset = await mount(null);
  await unset.pick("Slate");
  assert.equal(unset.reported(), "slate");
  await unset.unmount();
});
