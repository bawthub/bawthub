import assert from "node:assert/strict";
import test, { after, before, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { derivePalette } from "@/lib/botColorUtils";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  MutationObserver: { configurable: true, value: window.MutationObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// happy-dom has no layout: elements report the rect in their data-test-rect.
const ElementClass = window.Element.prototype as unknown as {
  getBoundingClientRect(this: Element): DOMRect;
};
const originalRect = ElementClass.getBoundingClientRect;
ElementClass.getBoundingClientRect = function (this: Element) {
  const raw = this.getAttribute("data-test-rect");
  if (!raw) return originalRect.call(this);
  const [left, top, right, bottom] = JSON.parse(raw) as number[];
  return { left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top, toJSON() {} } as DOMRect;
};

let ReasoningTopDrawer: typeof import("../ReasoningTopDrawer").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  const preferences = await import("@/lib/preferences");
  mock.module("@/lib/preferences", { namedExports: {
    ...preferences,
    usePreference<T,>(_key: string, fallback: T): [T, (value: T) => void] {
      return React.useState<T>(fallback);
    },
  } });
  ReasoningTopDrawer = (await import("../ReasoningTopDrawer")).default;
  createRoot = (await import("react-dom/client")).createRoot;
});
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
after(() => {
  queryClient.clear();
  ElementClass.getBoundingClientRect = originalRect;
});

/** A 792 px split pane whose drawer host spans it. */
async function mountInPane(portalToViewport: boolean) {
  const pane = document.createElement("div");
  pane.setAttribute("data-chat-pane", "fixture");
  pane.setAttribute("data-test-rect", "[0,0,792,900]");
  const host = document.createElement("div");
  host.setAttribute("data-test-rect", "[0,0,792,900]");
  pane.append(host);
  document.body.append(pane);
  const root = createRoot(host);
  await act(async () => root.render(
    <QueryClientProvider client={queryClient}>
      <ReasoningTopDrawer title="Fixture" reasoning="Working"
        activity={{ parts: [], calls: [], ordered: false }} phase={null} live={false} visible
        palette={derivePalette("#336699")} portalToViewport={portalToViewport} onReadingChange={() => {}} />
    </QueryClientProvider>,
  ));
  return {
    pane,
    rightPadding: () => {
      // The viewport drawer portals to document.body, so find it by its layer.
      const drawer = document.querySelector<HTMLElement>('[class*="z-[110]"]');
      assert.ok(drawer);
      return drawer.style.paddingRight;
    },
    cleanup: async () => {
      await act(async () => root.unmount());
      pane.remove();
    },
  };
}

function cornerControl(rect: string, attrs: Record<string, string> = {}) {
  const control = document.createElement("button");
  control.setAttribute("data-pane-corner-control", "");
  control.setAttribute("data-test-rect", rect);
  for (const [name, value] of Object.entries(attrs)) control.setAttribute(name, value);
  return control;
}

test("pane drawer clears an Unpin button that mounts without a pane resize", async () => {
  const ui = await mountInPane(false);
  try {
    assert.match(ui.rightPadding(), /\+ 8px\)$/);
    const unpin = cornerControl("[736,12,780,56]");
    await act(async () => { ui.pane.append(unpin); });
    assert.match(ui.rightPadding(), /\+ 64px\)$/);
    await act(async () => { unpin.remove(); });
    assert.match(ui.rightPadding(), /\+ 8px\)$/);
  } finally { await ui.cleanup(); }
});

test("pane drawer ignores corner controls outside its own pane", async () => {
  const ui = await mountInPane(false);
  const foreign = cornerControl("[736,12,780,56]");
  try {
    await act(async () => { document.body.append(foreign); });
    assert.match(ui.rightPadding(), /\+ 8px\)$/);
  } finally {
    foreign.remove();
    await ui.cleanup();
  }
});

test("viewport-portaled drawer keeps pane corner controls out of its padding", async () => {
  const ui = await mountInPane(true);
  try {
    await act(async () => { ui.pane.append(cornerControl("[736,12,780,56]")); });
    assert.match(ui.rightPadding(), /\+ 8px\)$/);
  } finally { await ui.cleanup(); }
});
