/** The top menu's dock beside the last pane, published as page-wide variables. */
import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useRef } from "react";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/", width: 1440, height: 900 });
const frames = new Map<number, () => void>();
let frameId = 0;
for (const [key, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node,
  ResizeObserver: win.ResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: (run: () => void) => { frames.set(++frameId, run); return frameId; },
  cancelAnimationFrame: (id: number) => { frames.delete(id); },
})) Object.defineProperty(globalThis, key, { configurable: true, value });
const paint = () => { const due = [...frames.values()]; frames.clear(); for (const run of due) run(); };

test("only a dock that moves or ends changes the page-wide variables", async () => {
  const { createRoot } = await import("react-dom/client");
  const { useRoutePaneNavDock } = await import("./useRoutePaneNavDock");
  let edge = 723;
  function Split({ chat, active = true, isDragging = false }: { chat: string; active?: boolean; isDragging?: boolean }) {
    const pane = useRef<HTMLDivElement>(null);
    useRoutePaneNavDock({ active, isDragging, owner: "split", routePaneRef: pane, targetKey: chat });
    return <div ref={(el) => { pane.current = el; if (el) el.getBoundingClientRect = () => ({ left: edge }) as DOMRect; }} />;
  }
  const root = createRoot(win.document.createElement("div") as unknown as Element);
  const { style } = win.document.documentElement;
  const now = () => [style.getPropertyValue("--workspace-route-pane-left"), style.getPropertyValue("--workspace-nav-dock-duration")];
  const show = (ui: React.ReactElement) => act(async () => root.render(ui));

  await show(<Split chat="one" />);
  assert.deepEqual(now(), ["723px", "0s"], "the first dock snaps into place");
  paint();
  assert.deepEqual(now(), ["723px", "0.28s"]);

  // Another chat in the same pane: nothing moved, so nothing is written.
  const writes: string[] = [];
  const set = style.setProperty.bind(style);
  style.setProperty = (name: string, value: string) => { writes.push(`${name}=${value}`); set(name, value); };
  await show(<Split chat="two" />);
  paint();
  assert.deepEqual(writes, []);

  edge = 480;
  await show(<Split chat="two,three" />);
  assert.deepEqual(now(), ["480px", "0s"], "a new last pane snaps too");
  paint();
  assert.deepEqual(now(), ["480px", "0.28s"]);
  await show(<Split chat="two,three" isDragging />);
  assert.deepEqual(now(), ["480px", "0s"], "a drag is followed, not animated");
  await show(<Split chat="two,three" />);
  assert.deepEqual(now(), ["480px", "0.28s"]);

  await show(<Split chat="two" active={false} />);
  assert.deepEqual(now(), ["0px", "0s"]);
  await show(<Split chat="two" />);
  await act(async () => root.unmount());
  assert.deepEqual(now(), ["0px", "0s"], "leaving gives the menu back its full width");
});
