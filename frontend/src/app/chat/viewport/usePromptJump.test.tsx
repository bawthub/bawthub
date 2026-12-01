import assert from "node:assert/strict";
import test from "node:test";
import React, { act, createRef } from "react";
import { Window } from "happy-dom";
import { usePromptJump } from "./usePromptJump";

const browser = new Window({ url: "http://localhost/" });
const frames: FrameRequestCallback[] = [];
Object.defineProperties(globalThis, {
  window: { configurable: true, value: browser },
  document: { configurable: true, value: browser.document },
  CSS: { configurable: true, value: browser.CSS },
  requestAnimationFrame: { configurable: true, value: (fn: FrameRequestCallback) => frames.push(fn) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("offscreen prompt jump survives history rebase and centers the mounted row once", async (t) => {
  const { createRoot } = await import("react-dom/client");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = document.createElement("div");
  const scroll = document.createElement("div");
  const scrollRef = createRef<HTMLDivElement>();
  scrollRef.current = scroll;
  Object.defineProperties(scroll, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 1000 },
    getBoundingClientRect: { value: () => ({ top: 0, bottom: 400 }) },
  });

  const scrolls: number[] = [];
  const virtualizer = { scrollToIndex: (index: number) => { scrolls.push(index); } };
  const request = { requestId: 1, messageId: "wake-up" };
  const onSettled = t.mock.fn();
  const root = createRoot(host);
  function Harness({ index }: { index: number }) {
    usePromptJump(request, index, scrollRef, virtualizer, onSettled);
    return null;
  }
  const render = (index: number) => act(async () => root.render(<Harness index={index} />));
  const frame = () => {
    const callback = frames.shift();
    assert.ok(callback);
    callback(0);
  };

  try {
    await render(7);
    frame();
    assert.deepEqual(scrolls, [7]);

    // Older rows arrive while the virtualizer is still mounting the target.
    await render(19);
    t.mock.timers.tick(70);
    assert.deepEqual(scrolls, [7], "cancelled retry must not scroll or finish");
    assert.equal(onSettled.mock.callCount(), 0);
    frame();
    assert.deepEqual(scrolls, [7, 19]);

    const row = document.createElement("div");
    row.dataset.msgId = request.messageId;
    Object.defineProperty(row, "getBoundingClientRect", {
      value: () => ({ top: 219 - scroll.scrollTop, bottom: 319 - scroll.scrollTop }),
    });
    scroll.append(row);
    t.mock.timers.tick(70);
    assert.equal(scroll.scrollTop, 69);
    frame();
    assert.equal(onSettled.mock.callCount(), 1);

    await render(20);
    assert.deepEqual(frames, [], "a completed request must not restart after refresh");
    assert.equal(onSettled.mock.callCount(), 1);
  } finally {
    await act(async () => root.unmount());
  }
});
