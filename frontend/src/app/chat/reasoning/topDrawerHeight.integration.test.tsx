import assert from "node:assert/strict";
import test, { after, before, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { derivePalette } from "@/lib/botColorUtils";
import { useChatBubbleSizeClasses } from "../chatBubbleSize";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const heightKey = "chat-reasoning-dock-max-height-vh";
const expandedKey = "chat-reasoning-dock-expanded";
const saved = new Map<string, unknown>();
const writes: string[] = [];
let ReasoningTopDrawer: typeof import("../ReasoningTopDrawer").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  const preferences = await import("@/lib/preferences");
  mock.module("@/lib/preferences", { namedExports: {
    ...preferences,
    usePreference<T,>(key: string, fallback: T): [T, (value: T) => void] {
      const [value, setValue] = React.useState<T>(() => saved.has(key) ? saved.get(key) as T : fallback);
      return [value, (next: T) => { saved.set(key, next); writes.push(key); setValue(next); }];
    },
  } });
  ReasoningTopDrawer = (await import("../ReasoningTopDrawer")).default;
  createRoot = (await import("react-dom/client")).createRoot;
});
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
after(() => queryClient.clear());

async function mount(portalToViewport: boolean) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let reasoningClasses = "";
  function Fixture() {
    reasoningClasses = useChatBubbleSizeClasses().reasoningBody;
    return <ReasoningTopDrawer title="Fixture" reasoning={"One line\nTwo lines\nThree lines"}
      activity={{ parts: [], calls: [], ordered: false }} phase={null} live={false} visible
      palette={derivePalette("#336699")} portalToViewport={portalToViewport} onReadingChange={() => {}} />;
  }
  await act(async () => root.render(<QueryClientProvider client={queryClient}><Fixture /></QueryClientProvider>));
  return { reasoningClasses: () => reasoningClasses, cleanup: async () => {
    await act(async () => root.unmount());
    host.remove();
  } };
}

function separator() {
  const handle = document.querySelector<HTMLElement>('[role="separator"][aria-label="Resize docked reasoning maximum height"]');
  assert.ok(handle);
  return handle;
}
function body() {
  const region = document.querySelector<HTMLElement>('[role="region"][aria-label="Live reasoning"]');
  assert.ok(region);
  return region;
}
async function press(key: string) {
  await act(async () => separator().dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }) as unknown as Event));
}
function toggle() {
  const button = document.querySelector<HTMLButtonElement>('button[aria-expanded]');
  assert.ok(button);
  return button;
}

for (const portal of [false, true]) {
  test(`${portal ? "viewport" : "pane"}: small cap restores, keyboard/ARIA agree, only chevron collapses`, async () => {
    saved.clear(); writes.length = 0;
    saved.set(heightKey, 8);
    const ui = await mount(portal);
    try {
      assert.equal(separator().getAttribute("aria-valuemin"), "5");
      assert.equal(separator().getAttribute("aria-valuenow"), "8");
      assert.ok(body().style.maxHeight.includes("8vh"));
      // happy-dom does not lay out CSS: verify the one-line + padding/border guard
      // and that lh resolves against the unchanged reasoning text-size preference.
      assert.equal(body().style.minHeight, "max(2.75rem, calc(1lh + 1.5rem + 1px))");
      for (const token of ui.reasoningClasses().split(" ")) assert.ok(body().classList.contains(token));
      assert.equal(separator().tabIndex, 0);
      assert.ok(separator().classList.contains("h-11"));
      assert.equal(writes.length, 0, "restore must not overwrite preferences");
      await press("ArrowUp");
      await press("ArrowUp");
      assert.equal(separator().getAttribute("aria-valuenow"), "5");
      assert.equal(saved.get(heightKey), 5);
      assert.ok(body().style.maxHeight.includes("5vh"));
      assert.equal(toggle().getAttribute("aria-expanded"), "true");
      await press("ArrowDown");
      assert.equal(separator().getAttribute("aria-valuenow"), "10");
      await act(async () => toggle().click());
      assert.ok(document.querySelector('[role="region"][aria-label="Live reasoning"]') === null);
      assert.ok(document.querySelector('[role="separator"]') === null);
      assert.equal(toggle().getAttribute("aria-expanded"), "false");
      await act(async () => toggle().click());
      assert.equal(separator().getAttribute("aria-valuenow"), "10");
      assert.ok(writes.every(key => key === heightKey || key === expandedKey), "no global text preference writes");
    } finally { await ui.cleanup(); }
    const restored = await mount(portal);
    try {
      assert.equal(separator().getAttribute("aria-valuenow"), "10");
      assert.ok(body().style.maxHeight.includes("10vh"));
    } finally { await restored.cleanup(); }
  });
}
