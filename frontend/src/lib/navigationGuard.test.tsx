import assert from "node:assert/strict";
import test, { before, beforeEach } from "node:test";
import React, { act, useEffect, useState } from "react";
import { BrowserRouter, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/start" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// A history whose traversal is under the test's control: go() moves and fires
// popstate at once, as a browser does after a Back press.
const entries: Array<{ url: string; state: unknown }> = [{ url: "http://localhost/start", state: null }];
let at = 0;
const show = () => window.happyDOM.setURL(entries[at].url);
const write = (state: unknown, url?: string) => ({ state, url: new URL(url ?? entries[at].url, entries[at].url).href });
const history = {
  get state() { return entries[at].state; },
  pushState(state: unknown, _: string, url?: string) { entries.splice(at + 1); entries.push(write(state, url)); at += 1; show(); },
  replaceState(state: unknown, _: string, url?: string) { entries[at] = write(state, url); show(); },
  go(delta: number) {
    at += delta;
    show();
    window.dispatchEvent(new window.PopStateEvent("popstate"));
  },
};
Object.defineProperty(window, "history", { configurable: true, value: history });

let guard: typeof import("./navigationGuard");
let SaveBar: typeof import("./ui/SaveBar");
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  guard = await import("./navigationGuard");
  SaveBar = await import("./ui/SaveBar");
  ({ createRoot } = await import("react-dom/client"));
});

let asked = 0;
let answer = false;
beforeEach(() => {
  asked = 0;
  answer = false;
  (window as unknown as { confirm: () => boolean }).confirm = () => { asked += 1; return answer; };
});

let go: NavigateFunction;
let edit: () => void;
function Page() {
  const navigate = useNavigate();
  const location = useLocation();
  const [dirty, setDirty] = useState(false);
  useEffect(() => { go = navigate; edit = () => setDirty(true); });
  SaveBar.useSaveSection({
    dirty, save: async () => {}, discard: () => setDirty(false),
    leavesOn: (params) => params.get("bot") === "other",
  });
  return <p data-dirty={dirty}>{location.pathname + location.search}</p>;
}

async function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <BrowserRouter><guard.NavigationGuards>
      <SaveBar.SaveBarScope><Page /></SaveBar.SaveBarScope>
    </guard.NavigationGuards></BrowserRouter>,
  ));
  const p = () => host.querySelector("p")!;
  return {
    root, shown: () => p().textContent, dirty: () => p().getAttribute("data-dirty"),
    navigate: (to: string) => act(async () => { void go(to); }),
    back: () => act(async () => { history.go(-1); }),
  };
}

test("TASK-3988: code navigation asks before leaving unsaved edits", async () => {
  const page = await mount();
  await page.navigate("/bots?bot=one");
  await act(async () => edit());
  await page.navigate("/bots?bot=one&view=context");
  assert.equal(asked, 0, "another view of the same record is not leaving");
  await page.navigate("/tasks");
  await page.navigate("/bots?bot=other");
  assert.equal(asked, 2);
  assert.equal(page.shown(), "/bots?bot=one&view=context");
  assert.equal(page.dirty(), "true");
  answer = true;
  await page.navigate("/bots?bot=other");
  assert.equal(page.shown(), "/bots?bot=other");
  assert.equal(page.dirty(), "false");
  await act(async () => page.root.unmount());
});

test("TASK-3988: Back asks too; staying keeps the page, the address and the history", async () => {
  const page = await mount();
  await page.navigate("/first");
  await page.navigate("/second");
  await act(async () => edit());
  await page.back();
  assert.equal(asked, 1, "returning to the kept entry doesn't ask again");
  assert.equal(page.shown(), "/second");
  assert.equal(new URL(window.location.href).pathname, "/second");
  answer = true;
  await page.back();
  assert.equal(asked, 2);
  assert.equal(page.shown(), "/first");
  assert.equal(page.dirty(), "false");
  await page.navigate("/third");
  assert.equal(asked, 2, "nothing left to lose");
  await act(async () => page.root.unmount());
});
