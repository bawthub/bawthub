import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import React, { act, useEffect, useState } from "react";
import { BrowserRouter, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import { Window } from "happy-dom";

/** TASK-4296: the browser's Back closes a full-screen viewer and keeps the page under it. */
let createRoot: typeof import("react-dom/client").createRoot;
let Guards: typeof import("./navigationGuard").NavigationGuards;
let guardNavigation: typeof import("./navigationGuard").guardNavigation;
let Diff: typeof import("@/app/diffs/DiffOverlay").default;
let Picture: typeof import("@/app/chat/ImageLightbox").default;
let Prompt: typeof import("@/app/botForm/PromptFullscreenModal").PromptFullscreenModal;
let Raw: typeof import("@/app/(app)/(dashboard)/tools/raw/RawResultFullscreenModal").default;
let Campus: typeof import("@/app/(app)/(dashboard)/tools/campus/CampusMapFrame").CampusMapFrame;
let useOverlayEscape: typeof import("./ui/useOverlayEscape").useOverlayEscape;

const win = new Window({ url: "http://localhost/first" });
for (const [name, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, localStorage: win.localStorage,
  HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, Image: win.Image,
  ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
})) Object.defineProperty(globalThis, name, { configurable: true, value });
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ NavigationGuards: Guards, guardNavigation } = await import("./navigationGuard"));
  ({ default: Diff } = await import("@/app/diffs/DiffOverlay"));
  ({ default: Picture } = await import("@/app/chat/ImageLightbox"));
  ({ PromptFullscreenModal: Prompt } = await import("@/app/botForm/PromptFullscreenModal"));
  ({ default: Raw } = await import("@/app/(app)/(dashboard)/tools/raw/RawResultFullscreenModal"));
  ({ CampusMapFrame: Campus } = await import("@/app/(app)/(dashboard)/tools/campus/CampusMapFrame"));
  ({ useOverlayEscape } = await import("./ui/useOverlayEscape"));
});

// Longer than the picture's closing fade. In short turns: act() applies an update only as it ends.
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 40)); }); };
const step = async (run: () => void) => { await act(async () => run()); await settle(); };
const back = () => step(() => window.history.back());
const forward = () => step(() => window.history.forward());
const escape = () => step(() => { window.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }) as unknown as Event); });
const at = () => window.location.pathname + window.location.search;
const index = () => (window.history.state as { idx: number }).idx;
const has = (what: string) => document.querySelector(`[data-${what}]`) !== null;

let go: NavigateFunction;
let open: (what: string, on?: boolean) => void;
let shown: string[] = [];
let renders: string[] = [];

function Menu({ onClose }: { onClose: () => void }) {
  useOverlayEscape(true, onClose);
  return <i data-menu="" />;
}

/** A page with a viewer, a menu over it, a picture over that, and a popup that lives in the address. */
function Page() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [on, setOn] = useState<string[]>([]);
  const set = (what: string, next = true) => setOn((was) => next ? [...was, what] : was.filter((w) => w !== what));
  useEffect(() => { go = navigate; open = set; shown = on; renders.push(pathname + search); });
  const popup = search.includes("popup");
  return <>
    {on.includes("diff") && <Diff titleId="t" onClose={() => set("diff", false)}><b data-diff="" /></Diff>}
    {on.includes("prompt") && <Prompt name="Bot" text="" onText={() => {}} preview={false} onPreview={() => {}} onClose={() => set("prompt", false)} />}
    {on.includes("response") && <Raw method="GET" path="/x" result={{ success: true, status: 200, data: "ok" }} toneClassName="" onClose={() => set("response", false)} />}
    {on.includes("campus") && <Campus portrait={false} aspectRatio="1">{() => null}</Campus>}
    {on.includes("menu") && <Menu onClose={() => set("menu", false)} />}
    {on.includes("picture") && <Picture url="/a.png" onClose={() => set("picture", false)} />}
    {popup && <Menu onClose={() => { void navigate(-1); }} />}
  </>;
}

async function mount(t: TestContext, { first = false } = {}) {
  window.history.replaceState({ idx: 0, key: "one", usr: null }, "", "/first");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<BrowserRouter><Guards><Page /></Guards></BrowserRouter>));
  t.after(async () => { await act(async () => root.unmount()); await settle(); host.remove(); });
  if (!first) await step(() => { void go("/list?sort=new"); });
  renders = [];
}

for (const first of [false, true]) {
  const where = first ? "on the first page of a tab" : "on a page with others before it";
  const page = first ? "/first" : "/list?sort=new";
  for (const what of ["diff", "picture", "prompt", "response"]) {
    test(`Back closes only the ${what} ${where}, every time`, async (t) => {
      await mount(t, { first });
      const start = index();
      for (let round = 0; round < 3; round++) {
        await step(() => open(what));
        assert.deepEqual(shown, [what]);
        await back();
        assert.deepEqual(shown, []);
        assert.equal(at(), page);
        assert.equal(index(), start, "no step is left behind");
      }
      assert.ok(renders.every((r) => r === page), "the page under it never changed");
      if (!first) { await back(); assert.equal(at(), "/first"); }
    });
  }

  test(`Back leaves full-screen Campus, then the page ${where}`, async (t) => {
    await mount(t, { first });
    const start = index();
    await step(() => open("campus"));
    const full = () => document.querySelector("[role='dialog'][aria-label='Fullscreen Campus']");
    await step(() => document.querySelector<HTMLElement>("[aria-label='Open fullscreen Campus']")!.click());
    assert.ok(full());
    await back();
    assert.ok(!full());
    assert.deepEqual(shown, ["campus"]);
    assert.equal(at(), page);
    assert.equal(index(), start);
    if (!first) { await back(); assert.equal(at(), "/first"); }
  });

  test(`closing with Escape leaves no extra Back step ${where}`, async (t) => {
    await mount(t, { first });
    const start = index();
    await step(() => open("diff"));
    await escape();
    assert.deepEqual(shown, []);
    assert.equal(index(), start);
    if (!first) { await back(); assert.equal(at(), "/first"); }
  });

  test(`layers over a viewer close one Back at a time ${where}`, async (t) => {
    await mount(t, { first });
    const start = index();
    for (const what of ["diff", "menu", "picture"]) await step(() => open(what));
    for (const left of [["diff", "menu"], ["diff"], []]) {
      await back();
      assert.deepEqual(shown, left);
      assert.equal(at(), page);
    }
    assert.equal(index(), start);
  });

  test(`a popup opened from the viewer closes first, then the viewer ${where}`, async (t) => {
    await mount(t, { first });
    const start = index();
    await step(() => open("diff"));
    const popup = `${page}${page.includes("?") ? "&" : "?"}popup=1`;
    await step(() => { void go(popup); });
    assert.ok(has("menu"));
    await back();
    assert.equal(at(), page);
    assert.deepEqual(shown, ["diff"]);
    await step(() => { void go(popup); });
    await escape();
    assert.equal(at(), page);
    assert.deepEqual(shown, ["diff"]);
    await back();
    assert.deepEqual(shown, []);
    assert.equal(index(), start);
  });

  test(`a link followed from a viewer is not held, and Back returns to the page ${where}`, async (t) => {
    await mount(t, { first });
    const start = index();
    await step(() => open("diff"));
    await step(() => { open("diff", false); void go("/other"); });
    assert.equal(at(), "/other");
    await back();
    assert.equal(at(), page);
    assert.equal(index(), start);
  });

  test(`Forward returns to a page opened from a viewer, every time ${where}`, async (t) => {
    await mount(t, { first });
    const start = index();
    await step(() => open("diff"));
    await step(() => { open("diff", false); void go("/other"); });
    for (let round = 0; round < 3; round++) {
      await back();
      assert.equal(at(), page);
      assert.equal(index(), start);
      await forward();
      assert.equal(at(), "/other");
      assert.equal(renders.at(-1), "/other", "the page itself is shown, not only its address");
    }
  });
}

test("Forward after a viewer closed on the first page stays there", async (t) => {
  await mount(t, { first: true });
  await step(() => open("diff"));
  await back();
  await forward();
  assert.equal(at(), "/first");
  assert.equal(index(), 0);
  await step(() => { void go("/other"); });
  await back();
  assert.equal(at(), "/first");
  await forward();
  assert.equal(at(), "/other");
});

test("a page that refuses to be left on the way Forward stays, with no spare step", async (t) => {
  await mount(t, { first: true });
  await step(() => open("diff"));
  await step(() => { open("diff", false); void go("/other"); });
  await back();
  const stop = guardNavigation((next, current) => next.pathname === current.pathname);
  t.after(stop);
  await forward();
  assert.equal(at(), "/first");
  assert.equal(index(), 0);
  stop();
  await forward();
  assert.equal(at(), "/other");
});

test("a reload with a viewer open on the first page leaves no spare step", async (t) => {
  window.history.pushState({ idx: 1, key: "one", usr: null, spare: true }, "", "/first");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  await act(async () => root.render(<BrowserRouter><Guards><Page /></Guards></BrowserRouter>));
  await settle();
  assert.notEqual((window.history.state as { spare?: boolean }).spare, true);
});
