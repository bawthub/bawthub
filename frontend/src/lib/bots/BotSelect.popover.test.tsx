// TASK-1382: a BotSelect inside a popover that closes on an outside
// pointerdown (the All Tasks Filters menu). Its list is portaled to <body>,
// so without its own pointerdown guard, pressing an option closed the parent
// and unmounted the picker before the option's click could select it.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import React, { act, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/tasks/all" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  ResizeObserver: { configurable: true, value: win.ResizeObserver },
  getComputedStyle: { configurable: true, value: win.getComputedStyle.bind(win) },
  requestAnimationFrame: { configurable: true, value: win.requestAnimationFrame.bind(win) },
  cancelAnimationFrame: { configurable: true, value: win.cancelAnimationFrame.bind(win) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

after(() => win.happyDOM.close());

test("picking a bot inside a popover selects it and keeps the popover open", async () => {
  const { createRoot } = await import("react-dom/client");
  const { default: AnchoredPopover } = await import("@/lib/ui/AnchoredPopover");
  const { BotSelect } = await import("./BotSelect");
  const bots = [{ slug: "byte", name: "Byte", color: null, avatar: null, bot_type: "agent" }] as never[];
  let picked: string | null = null;

  function Harness() {
    const [open, setOpen] = useState(true);
    const anchor = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button ref={anchor} type="button">Filters</button>
        <AnchoredPopover open={open} onClose={() => setOpen(false)} anchorRef={anchor}>
          <div id="filters-panel">
            <BotSelect bots={bots} value={null} onChange={(slug) => { picked = slug; }} colorMap={{}} ariaLabel="Agent" />
          </div>
        </AnchoredPopover>
      </>
    );
  }

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
  try {
    const trigger = document.querySelector('button[aria-label="Agent"]') as unknown as HTMLElement;
    await act(async () => { trigger.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as unknown as Event); });
    const option = document.querySelector('[role="listbox"] button, [role="listbox"] [role="option"]') as unknown as HTMLElement;
    assert.ok(option, "the bot list opened");

    await act(async () => { option.dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event); });
    assert.ok(document.querySelector("#filters-panel"), "the parent popover stays open");
    assert.equal(option.isConnected, true, "the option is still mounted");
    await act(async () => { option.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as unknown as Event); });
    assert.equal(picked, "byte");

  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
