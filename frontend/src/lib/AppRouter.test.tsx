/**
 * TASK-4907: a page opens while a reply streams beside it. React Router's
 * default transition never finished there until React's 5 s limit.
 */
import assert from "node:assert/strict";
import test from "node:test";
import React, { useEffect, useSyncExternalStore } from "react";
import { Window } from "happy-dom";
import { useLocation, useNavigate } from "react-router-dom";

const win = new Window({ url: "http://localhost/chat/one", width: 1440, height: 900 });
for (const [key, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node,
})) Object.defineProperty(globalThis, key, { configurable: true, value });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let words = 0;
const readers = new Set<() => void>();
const subscribe = (reader: () => void) => { readers.add(reader); return () => { readers.delete(reader); }; };

function Streaming() {
  return <p>{useSyncExternalStore(subscribe, () => words)}</p>;
}
function work(ms: number) {
  const until = performance.now() + ms;
  while (performance.now() < until);
}
/** One of the many parts of a chat; together too slow to draw between two words. */
function Part() {
  useLocation();
  work(3);
  return null;
}
const nav: { go?: ReturnType<typeof useNavigate> } = {};
function Page() {
  const navigate = useNavigate();
  useEffect(() => { nav.go = navigate; }, [navigate]);
  return <main>{useLocation().pathname}</main>;
}

test("a chat opens while another one streams", async () => {
  const { createRoot } = await import("react-dom/client");
  const { AppRouter } = await import("./AppRouter");
  const host = win.document.createElement("div");
  const root = createRoot(host as unknown as Element);
  root.render(<AppRouter><Streaming />{Array.from({ length: 30 }, (_, i) => <Part key={i} />)}<Page /></AppRouter>);
  const shown = () => host.querySelector("main")?.textContent;
  while (!shown()) await sleep(10);
  const stream = setInterval(() => { words += 1; for (const reader of readers) reader(); }, 15);
  try {
    await sleep(100);
    const clicked = performance.now();
    nav.go!("/chat/two");
    while (shown() !== "/chat/two" && performance.now() - clicked < 8000) await sleep(10);
    const took = performance.now() - clicked;
    assert.ok(took < 3000, `the chat took ${Math.round(took)} ms to open`);
  } finally {
    clearInterval(stream);
    root.unmount();
  }
});
