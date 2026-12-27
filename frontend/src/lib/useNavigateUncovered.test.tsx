import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import React, { act, useEffect, useState } from "react";
import { BrowserRouter, useLocation, useNavigate } from "react-router-dom";
import { Window } from "happy-dom";
import { create } from "zustand";

/** TASK-4442: a tapped notification's page is not left under what was already open. */
let createRoot: typeof import("react-dom/client").createRoot;
let guards: typeof import("./navigationGuard");
let useOverlayEscape: typeof import("./ui/useOverlayEscape").useOverlayEscape;
let useNavigateUncovered: typeof import("./useNavigateUncovered").useNavigateUncovered;

const win = new Window({ url: "http://localhost/first" });
for (const [name, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, name, { configurable: true, value });
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  guards = await import("./navigationGuard");
  ({ useOverlayEscape } = await import("./ui/useOverlayEscape"));
  ({ useNavigateUncovered } = await import("./useNavigateUncovered"));
});

const step = async (run: () => void) => {
  await act(async () => run());
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
};
const at = () => window.location.pathname + window.location.search;
const back = () => step(() => window.history.back());

let tap: (path: string) => void;
let go: (path: string) => void;
let open: (what: string) => void;
let shown: string[] = [];

function Bridge() {
  const navigate = useNavigateUncovered();
  useEffect(() => { tap = navigate; });
  return null;
}
function Viewer({ onClose }: { onClose: () => void }) {
  useOverlayEscape(true, onClose);
  guards.useBackClosesViewer();
  return null;
}
function Layer({ onClose }: { onClose: () => void }) {
  useOverlayEscape(true, onClose);
  return null;
}
// An address can open a popup kept in a store, as an approval's does.
const useApproval = create<{ open: boolean }>(() => ({ open: false }));
function Page() {
  const navigate = useNavigate();
  const { search } = useLocation();
  const [on, setOn] = useState<string[]>([]);
  const close = (what: string) => setOn((was) => was.filter((w) => w !== what));
  useEffect(() => { go = (path) => { void navigate(path); }; open = (what) => setOn((was) => [...was, what]); shown = on; });
  const approval = useApproval((s) => s.open);
  useEffect(() => { if (search.includes("approval")) useApproval.setState({ open: true }); }, [search]);
  return <>
    {on.includes("picture") && <Viewer onClose={() => close("picture")} />}
    {on.includes("search") && <Layer onClose={() => close("search")} />}
    {approval && <Layer onClose={() => useApproval.setState({ open: false })} />}
    {search.includes("item") && <Layer onClose={() => { void navigate(-1); }} />}
  </>;
}

async function mount(t: TestContext) {
  window.history.replaceState({ idx: 0, key: "one", usr: null }, "", "/first");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<BrowserRouter><guards.NavigationGuards><Bridge /><Page /></guards.NavigationGuards></BrowserRouter>));
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
}

test("a picture and a search over it close, and Back returns to the page", async (t) => {
  await mount(t);
  await step(() => open("picture"));
  await step(() => open("search"));
  await step(() => tap("/chat/helper?message=1"));
  assert.deepEqual(shown, []);
  assert.equal(at(), "/chat/helper?message=1");
  await back();
  assert.equal(at(), "/first");
});

test("the same address again still uncovers it", async (t) => {
  await mount(t);
  await step(() => tap("/chat/helper?message=1"));
  await step(() => open("picture"));
  await step(() => tap("/chat/helper?message=1"));
  assert.deepEqual(shown, []);
  assert.equal(at(), "/chat/helper?message=1");
});

test("a popup in the old address is not stepped back from", async (t) => {
  await mount(t);
  await step(() => go("/first?item=1"));
  await step(() => tap("/chat/helper?message=1"));
  assert.equal(at(), "/chat/helper?message=1");
});

test("a popup the new address opens stays, also when one was open", async (t) => {
  await mount(t);
  await step(() => tap("/chat/helper?approval=1"));
  assert.equal(useApproval.getState().open, true);
  await step(() => tap("/chat/helper?approval=2"));
  assert.equal(useApproval.getState().open, true);
});

test("staying on the page keeps everything open, also on the next navigation", async (t) => {
  await mount(t);
  await step(() => open("picture"));
  const release = guards.guardNavigation(() => Promise.resolve(false));
  await step(() => tap("/chat/helper?message=1"));
  release();
  assert.equal(at(), "/first");
  assert.deepEqual(shown, ["picture"]);
  await step(() => go("/list"));
  assert.deepEqual(shown, ["picture"]);
});

test("they close once the user agrees to leave", async (t) => {
  await mount(t);
  await step(() => open("picture"));
  let answer: (ok: boolean) => void = () => {};
  const release = guards.guardNavigation(() => new Promise((r) => { answer = r; }));
  t.after(release);
  await step(() => tap("/chat/helper?message=1"));
  assert.deepEqual(shown, ["picture"]);
  await step(() => answer(true));
  assert.equal(at(), "/chat/helper?message=1");
  assert.deepEqual(shown, []);
});
