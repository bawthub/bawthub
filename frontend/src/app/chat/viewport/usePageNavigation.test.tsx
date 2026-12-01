import assert from "node:assert/strict";
import test from "node:test";
import React, { act, createRef } from "react";
import { Window } from "happy-dom";
import { usePageNavigation } from "./usePageNavigation";
import type { HistoryPageOutcome } from "./promptSeek";

const browser = new Window({ url: "http://localhost/" });
const frames: FrameRequestCallback[] = [];
Object.defineProperties(globalThis, {
  window: { configurable: true, value: browser },
  document: { configurable: true, value: browser.document },
  HTMLElement: { configurable: true, value: browser.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  requestAnimationFrame: { configurable: true, value: (fn: FrameRequestCallback) => frames.push(fn) },
});

async function mount(load: () => Promise<HistoryPageOutcome>) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const ref = createRef<HTMLDivElement>();
  ref.current = document.createElement("div");
  Object.defineProperties(ref.current, {
    scrollHeight: { value: 2000 }, clientHeight: { value: 600 },
  });
  const writes: string[] = [];
  let cancelled = 0;
  let api: ReturnType<typeof usePageNavigation> | undefined;
  function Harness({ scope }: { scope: string }) {
    api = usePageNavigation({
      scope, scrollContainerRef: ref, hasMore: true, hasMoreNewer: true,
      loadOlderMessages: load, loadNewerMessages: load,
      cancelMessageSeek: () => { cancelled += 1; }, setScrollSuspended: () => {},
      lockScroll: () => {}, scrollPage: (direction) => writes.push(direction),
    });
    return null;
  }
  const render = (scope = "first") => act(async () => root.render(<Harness scope={scope} />));
  await render();
  return {
    get: () => { assert.ok(api); return api; }, ref, render, writes,
    getCancelled: () => cancelled,
    flushFrames: () => act(async () => { while (frames.length) frames.shift()?.(0); }),
    cleanup: async () => { await act(async () => root.unmount()); host.remove(); frames.length = 0; },
  };
}

test("page intent uses the sole scroll owner and cancels message seeking", async () => {
  const ui = await mount(async () => { throw new Error("must not page at mid-scroll"); });
  try {
    ui.ref.current!.scrollTop = 600;
    await act(async () => ui.get().goPage("previous"));
    assert.deepEqual(ui.writes, ["previous"]);
    assert.equal(ui.getCancelled(), 1);
  } finally { await ui.cleanup(); }
});

test("switching away and back mid-load clears the old spinner and allows a fresh seek", async () => {
  const pending: ((outcome: HistoryPageOutcome) => void)[] = [];
  const ui = await mount(() => new Promise((resolve) => pending.push(resolve)));
  try {
    await act(async () => ui.get().goPage("previous"));
    assert.equal(ui.get().seeking, "previous");
    await ui.render("different-thread");
    await ui.render();
    assert.equal(ui.get().seeking, null);
    await act(async () => ui.get().goPage("previous"));
    assert.equal(pending.length, 2);
    await act(async () => pending[0]("loaded"));
    await ui.flushFrames();
    assert.deepEqual(ui.writes, []);
    assert.equal(ui.get().seeking, "previous");
    await act(async () => pending[1]("exhausted"));
    assert.equal(ui.get().seeking, null);
  } finally { await ui.cleanup(); }
});

test("failed edge paging stays retryable and moves only after rows settle", async () => {
  let calls = 0;
  const ui = await mount(async () => ++calls === 1 ? "failed" : "loaded");
  try {
    await act(async () => ui.get().goPage("previous"));
    assert.equal(ui.get().failed, "previous");
    assert.deepEqual(ui.writes, []);
    await act(async () => ui.get().goPage("previous"));
    assert.equal(ui.get().seeking, "previous");
    await ui.flushFrames();
    assert.equal(calls, 2);
    assert.deepEqual(ui.writes, ["previous"]);
    assert.equal(ui.get().seeking, null);
  } finally { await ui.cleanup(); }
});

test("follow cancellation or scope switch cannot apply a stale loaded-page jump", async () => {
  const ui = await mount(async () => "loaded");
  try {
    await act(async () => ui.get().goPage("previous"));
    await act(async () => ui.get().cancel());
    await ui.flushFrames();
    assert.deepEqual(ui.writes, []);
    await act(async () => ui.get().goPage("previous"));
    await ui.render("different-thread");
    await ui.flushFrames();
    assert.deepEqual(ui.writes, []);
    assert.equal(ui.get().seeking, null);
  } finally { await ui.cleanup(); }
});
