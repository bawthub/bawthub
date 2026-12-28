import assert from "node:assert/strict";
import test from "node:test";
import React, { act, createRef } from "react";
import { Window } from "happy-dom";
import { AnchorModeProvider } from "../AnchorContext";
import { useAnchorLanding } from "./useAnchorLanding";

const browser = new Window({ url: "http://localhost/" });
const frames: FrameRequestCallback[] = [];
Object.defineProperties(globalThis, {
  window: { configurable: true, value: browser },
  document: { configurable: true, value: browser.document },
  CSS: { configurable: true, value: browser.CSS },
  requestAnimationFrame: { configurable: true, value: (fn: FrameRequestCallback) => frames.push(fn) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("a linked message lands once, after its row settles, and a history load restarts it", async (t) => {
  const { createRoot } = await import("react-dom/client");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scroll = document.createElement("div");
  const scrollRef = createRef<HTMLDivElement>();
  scrollRef.current = scroll;
  Object.defineProperties(scroll, {
    clientHeight: { value: 400 },
    getBoundingClientRect: { value: () => ({ top: 0, bottom: 400 }) },
  });
  const scrolls: number[] = [];
  const virtualizer = { scrollToIndex: (index: number) => { scrolls.push(index); } };
  const onReady = t.mock.fn();
  const root = createRoot(document.createElement("div"));
  function Harness({ index, messages }: { index: number; messages: readonly unknown[] }) {
    useAnchorLanding("linked", index, messages, null, scrollRef, virtualizer, onReady);
    return null;
  }
  const render = (index: number, messages: readonly unknown[]) =>
    act(async () => root.render(<Harness index={index} messages={messages} />));
  /** Run frames and retry timers until nothing is waiting. */
  const settle = () => {
    for (let i = 0; i < 60; i++) {
      for (const frame of frames.splice(0)) frame(0);
      t.mock.timers.tick(80);
    }
  };

  try {
    await render(-1, []);
    assert.equal(frames.length, 0, "a message that isn't loaded yet has nowhere to land");
    await render(4, ["a"]);
    frames.shift()?.(0);
    await render(9, ["a", "b"]);
    assert.deepEqual(scrolls, [4]);

    const row = document.createElement("div");
    row.dataset.msgId = "linked";
    Object.defineProperty(row, "getBoundingClientRect", {
      value: () => ({ top: 1500 - scroll.scrollTop, bottom: 1600 - scroll.scrollTop }),
    });
    scroll.append(row);
    settle();
    assert.equal(onReady.mock.callCount(), 1);
    assert.equal(scroll.scrollTop, 1350);

    scroll.scrollTop = 10;
    await render(10, ["a", "b", "c"]);
    settle();
    assert.equal(scroll.scrollTop, 10, "after landing, the reader's own scrolling stands");
    assert.equal(onReady.mock.callCount(), 1);
  } finally {
    await act(async () => root.unmount());
  }
});

for (const arrives of ["in time", "late", "after the reader scrolled"] as const) test(`a link to part of a long reply centers that part when it arrives ${arrives}`, async (t) => {
  const { createRoot } = await import("react-dom/client");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  frames.length = 0;
  const scroll = document.createElement("div");
  const box = (el: HTMLElement, top: number, bottom: number) => Object.defineProperty(el, "getBoundingClientRect", {
    value: () => ({ top: top - scroll.scrollTop, bottom: bottom - scroll.scrollTop }),
  });
  Object.defineProperties(scroll, {
    clientHeight: { value: 400 }, getBoundingClientRect: { value: () => ({ top: 0, bottom: 400 }) },
  });
  const row = document.createElement("div");
  row.dataset.msgId = "linked";
  box(row, 1000, 5000);
  scroll.append(row);
  const scrollRef = { current: scroll };
  const virtualizer = { scrollToIndex: () => {} };
  const messages = ["a"];
  const onReady = t.mock.fn();
  function Harness({ activity }: { activity: string }) {
    useAnchorLanding("linked", 0, messages, activity, scrollRef, virtualizer, onReady);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = (activity: string) =>
    act(async () => root.render(<AnchorModeProvider anchorMode part="question"><Harness activity={activity} /></AnchorModeProvider>));
  await render("none");
  const run = (times: number) => {
    for (let i = 0; i < times; i++) {
      for (const frame of frames.splice(0)) frame(0);
      t.mock.timers.tick(80);
    }
  };
  try {
    run(10);
    assert.equal(onReady.mock.callCount(), 0, "the tool cards have not loaded yet");
    if (arrives !== "in time") {
      run(60);
      assert.equal(onReady.mock.callCount(), 1, "the curtain does not wait for them");
    }
    if (arrives === "after the reader scrolled") {
      scroll.dispatchEvent(new browser.Event("wheel") as unknown as Event);
      scroll.scrollTop = 10;
    }
    const question = document.createElement("div");
    question.dataset.messagePart = "question";
    box(question, 4500, 4600);
    row.append(question);
    await render("loaded");
    run(30);
    assert.ok(onReady.mock.callCount() > 0);
    assert.equal(scroll.scrollTop, arrives === "after the reader scrolled" ? 10 : 4350);
  } finally {
    await act(async () => root.unmount());
  }
});
