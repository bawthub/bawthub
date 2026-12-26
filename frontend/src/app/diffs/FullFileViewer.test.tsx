import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FullFileContent, FullFileSource } from "./fullFileSource";

const window = new Window({ url: "http://localhost/repos?view=task" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
Object.defineProperty(window.HTMLElement.prototype, "offsetParent", {
  configurable: true, get(this: HTMLElement) { return this.isConnected ? this.parentElement : null; },
});
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
const text = (value: string): FullFileContent => ({ kind: "text", text: value, truncated: false });

/** Wait for the user-visible query result across React's commit/effect and
 * React Query's notification ticks, rather than treating 10 ms as completion.
 */
async function waitForText(container: Element, pattern: RegExp): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!pattern.test(container.textContent ?? "")) {
    assert.ok(Date.now() < deadline, `Expected ${pattern}, received ${container.textContent}`);
    await act(async () => { await settle(); });
  }
}

test("a late response cannot replace a newer file selection", async () => {
  const { createRoot } = await import("react-dom/client");
  const { default: Viewer } = await import("./FullFileViewer");
  let finishA!: (v: FullFileContent) => void;
  let finishB!: (v: FullFileContent) => void;
  const a: FullFileSource = { key: "a", path: "a.ts", label: "Current filesystem",
    load: () => new Promise((r) => { finishA = r; }) };
  const b: FullFileSource = { key: "b", path: "b.ts", label: "Current filesystem",
    load: () => new Promise((r) => { finishB = r; }) };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient();
  const render = (source: FullFileSource) => act(async () => root.render(
    <QueryClientProvider client={client}><Viewer source={source} /></QueryClientProvider>,
  ));
  try {
    await render(a);
    await render(b);
    await act(async () => { finishB(text("LATEST")); await settle(); });
    await waitForText(host, /LATEST/);
    assert.match(host.textContent ?? "", /LATEST/);
    await act(async () => { finishA(text("OBSOLETE")); await settle(); });
    assert.match(host.textContent ?? "", /LATEST/);
    assert.doesNotMatch(host.textContent ?? "", /OBSOLETE/);
  } finally { await act(async () => root.unmount()); host.remove(); client.clear(); }
});

test("omitted oversized historical bytes are not presented as a genuine empty file", async () => {
  const { createRoot } = await import("react-dom/client");
  const { default: Viewer } = await import("./FullFileViewer");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient();
  try {
    for (const truncated of [true, false]) {
      const source: FullFileSource = {
        key: `historical-empty-${truncated}`, path: "large-historical.ts", label: "Task commits",
        load: async () => ({ kind: "text", text: "", truncated }),
      };
      await act(async () => {
        root.render(<QueryClientProvider client={client}><Viewer source={source} /></QueryClientProvider>);
        await settle();
      });
      await act(async () => { await settle(); });
      if (truncated) {
        assert.match(host.textContent ?? "", /contents omitted.*capture limit/);
        assert.doesNotMatch(host.textContent ?? "", /Empty file \(0 bytes\)/);
      } else {
        assert.match(host.textContent ?? "", /Empty file \(0 bytes\)/);
        assert.doesNotMatch(host.textContent ?? "", /contents omitted/);
      }
    }
  } finally { await act(async () => root.unmount()); host.remove(); client.clear(); }
});

test("nested full-file popup preserves outer diff, focus, scroll, route and body lock", async () => {
  const { createRoot } = await import("react-dom/client");
  const { default: DiffOverlay } = await import("./DiffOverlay");
  const { default: FullFileModal } = await import("./FullFileModal");
  const source: FullFileSource = { key: "nested", path: "long/path/file.ts", label: "Saved turn snapshot · version 1",
    load: async () => ({ kind: "text", text: "safe content", truncated: true }) };
  function App() {
    const [outer, setOuter] = useState(false);
    const [inner, setInner] = useState(false);
    return <><button onClick={() => setOuter(true)}>Open diff</button>
      {outer && <DiffOverlay titleId="outer" onClose={() => setOuter(false)}>
        <h2 id="outer">Outer diff</h2>
        <div data-scroll style={{ overflow: "auto" }}><button onClick={() => setInner(true)}>Full file</button></div>
        {inner && <FullFileModal source={source} onClose={() => setInner(false)} />}
      </DiffOverlay>}
    </>;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const client = new QueryClient();
  document.body.style.overflow = "clip";
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><App /></QueryClientProvider>));
    const open = host.querySelector("button");
    assert.ok(open);
    open.focus();
    await act(async () => open.click());
    const action = document.querySelector<HTMLButtonElement>("[data-scroll] button");
    const scroll = document.querySelector<HTMLElement>("[data-scroll]");
    assert.ok(action); assert.ok(scroll);
    scroll.scrollTop = 123;
    action.focus();
    await act(async () => { action.click(); });
    const dialogs = document.querySelectorAll('[role="dialog"]');
    assert.equal(dialogs.length, 2);
    assert.equal(host.contains(dialogs[1]), false);
    assert.equal(document.body.style.overflow, "hidden");
    await waitForText(dialogs[1], /Partial file/);
    assert.match(dialogs[1].textContent ?? "", /Partial file/);
    const close = dialogs[1].querySelector<HTMLButtonElement>('[aria-label="Close full file"]');
    assert.ok(close);
    close.focus();
    await act(async () => { close.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }) as unknown as Event); });
    assert.ok(document.activeElement === dialogs[1].querySelector('[aria-label="Refresh full file"]'));
    close.focus();
    await act(async () => { close.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event); });
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
    assert.equal(document.body.style.overflow, "hidden");
    assert.ok(document.activeElement === action);
    assert.equal(scroll.scrollTop, 123);
    assert.equal(window.location.search, "?view=task");
    await act(async () => { action.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event); });
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 0);
    assert.equal(document.body.style.overflow, "clip");
    assert.ok(document.activeElement === open);
  } finally { await act(async () => root.unmount()); host.remove(); client.clear(); document.body.style.overflow = ""; }
});

test("scroll locks survive out-of-order and duplicate release", async () => {
  const { lockOverlayScroll } = await import("@/lib/ui/overlayScrollLock");
  document.body.style.overflow = "auto";
  const outer = lockOverlayScroll(document.body);
  const inner = lockOverlayScroll(document.body);
  outer(); outer();
  assert.equal(document.body.style.overflow, "hidden");
  inner();
  assert.equal(document.body.style.overflow, "auto");
  document.body.style.overflow = "";
});
