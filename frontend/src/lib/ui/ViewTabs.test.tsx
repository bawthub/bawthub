import assert from "node:assert/strict";
import test, { before } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { RefreshCw } from "lucide-react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router-dom";

const window = new Window({ url: "http://localhost/tools/approvals" });
/** Records observers so a test can fire a geometry change. */
const observers: Array<() => void> = [];
class RecordingResizeObserver {
  private readonly fire: () => void;
  constructor(callback: () => void) { this.fire = () => callback(); }
  observe() { observers.push(this.fire); }
  disconnect() { observers.splice(0, observers.length, ...observers.filter((f) => f !== this.fire)); }
}
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Node: { configurable: true, value: window.Node },
  ResizeObserver: { configurable: true, value: RecordingResizeObserver },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const KeyboardEvent = window.KeyboardEvent as unknown as typeof globalThis.KeyboardEvent;

let createRoot: typeof import("react-dom/client").createRoot;
let ViewTabs: typeof import("./ViewTabs").ViewTabs;
let ViewTabPanel: typeof import("./ViewTabs").ViewTabPanel;
let edgeFadeMask: typeof import("./ViewTabs").edgeFadeMask;
let scrollToReveal: typeof import("./ViewTabs").scrollToReveal;
let PageToolbar: typeof import("./PageToolbar").PageToolbar;
let ViewBar: typeof import("./PageToolbar").ViewBar;
let readUrlView: typeof import("../useUrlView").readUrlView;
let urlViewHref: typeof import("../useUrlView").urlViewHref;
let useUrlView: typeof import("../useUrlView").useUrlView;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ ViewTabs, ViewTabPanel, edgeFadeMask, scrollToReveal } = await import("./ViewTabs"));
  ({ PageToolbar, ViewBar } = await import("./PageToolbar"));
  ({ readUrlView, urlViewHref, useUrlView } = await import("../useUrlView"));
});

const KEYS = ["pending", "rules", "operations", "releases", "audit"] as const;
type Key = (typeof KEYS)[number];

test("TASK-2173 URL view: unknown/missing falls back, switching keeps other params and hash, clears view-scoped ones", () => {
  assert.equal(readUrlView("", "tab", KEYS, "pending"), "pending");
  assert.equal(readUrlView("?tab=bogus", "tab", KEYS, "pending"), "pending");
  assert.equal(readUrlView("?tab=releases", "tab", KEYS, "pending"), "releases");
  assert.equal(
    urlViewHref({ pathname: "/tools/approvals", search: "?tab=operations&job=7&keep=1", hash: "#x" }, "tab", "rules", ["job"]),
    "/tools/approvals?tab=rules&keep=1#x",
  );
});

test("TASK-2173 edge fades and active-tab reveal", () => {
  assert.equal(edgeFadeMask(false, false), undefined);
  assert.match(edgeFadeMask(false, true)!, /^linear-gradient\(to right, #000 0, .*transparent 100%\)$/);
  assert.match(edgeFadeMask(true, false)!, /^linear-gradient\(to right, transparent 0, .*#000 100%\)$/);
  assert.equal(scrollToReveal(0, 300, 50, 120), 0, "already visible");
  assert.equal(scrollToReveal(0, 300, 350, 420), 140, "reveal right with fade margin");
  assert.equal(scrollToReveal(200, 300, 100, 150), 80, "reveal left with fade margin");
});

test("TASK-2173 ViewTabs keeps the active view in sight on resize and late counts, but respects a manual scroll", async () => {
  const layout = { width: 1500, tab: 80 };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const render = (count: number | null) => root.render(
    <ViewTabs label="v" idBase="g" value="audit" onChange={() => {}}
      items={KEYS.map((key) => ({ key, label: key, count: key === "audit" ? count : null }))} />,
  );
  await act(async () => render(null));

  // Fake layout: equal-width tabs in a row of `layout.width`; scrollLeft clamps like a browser.
  const box = host.querySelector("[data-view-tabs]") as unknown as HTMLDivElement;
  const tabs = Array.from(host.querySelectorAll('[role="tab"]')) as unknown as HTMLButtonElement[];
  let scroll = 0;
  const content = () => KEYS.length * layout.tab;
  Object.defineProperties(box, {
    clientWidth: { configurable: true, get: () => layout.width },
    scrollWidth: { configurable: true, get: () => Math.max(layout.width, content()) },
    scrollLeft: { configurable: true, get: () => scroll,
      set: (v: number) => { scroll = Math.min(Math.max(0, v), Math.max(0, content() - layout.width)); } },
    getBoundingClientRect: { configurable: true, value: () => ({ left: 0, right: layout.width, width: layout.width }) },
  });
  tabs.forEach((tab, i) => Object.defineProperty(tab, "getBoundingClientRect", { configurable: true,
    value: () => ({ left: i * layout.tab - scroll, right: (i + 1) * layout.tab - scroll, width: layout.tab }) }));
  const fire = () => act(async () => { observers.slice().forEach((f) => f()); });
  const auditVisible = () => {
    const r = tabs[4].getBoundingClientRect();
    return r.left >= 0 && r.right <= layout.width;
  };

  await fire();
  assert.equal(scroll, 0, "a wide row needs no scroll");
  layout.width = 300;
  await fire();
  assert.ok(auditVisible(), `shrinking the row re-reveals the active view (scrollLeft ${scroll})`);

  layout.tab = 100;
  await act(async () => render(104));
  await fire();
  assert.ok(auditVisible(), `a late count widening the tabs re-reveals it (scrollLeft ${scroll})`);

  // The user scrolls the row back; later content growth must not yank it.
  scroll = 0;
  await act(async () => { box.dispatchEvent(new window.Event("scroll") as unknown as Event); });
  layout.tab = 110;
  await fire();
  assert.equal(scroll, 0, "content growth leaves a manual scroll alone");
  layout.width = 320;
  await fire();
  assert.ok(auditVisible(), "a row resize reveals the active view again");

  await act(async () => root.unmount());
  host.remove();
});

function Harness() {
  const [view, setView] = useUrlView<Key>("tab", KEYS, "pending", { clear: ["job"] });
  const location = useLocation();
  const [clicks, setClicks] = useState(0);
  return (
    <>
      <ViewBar
        views={<ViewTabs label="Approvals views" idBase="t" value={view} onChange={setView}
          items={KEYS.map((key) => ({ key, label: key, count: key === "pending" ? 0 : null }))} />}
        toolbar={<PageToolbar label="Approvals actions" actions={[{ label: "Refresh", Icon: RefreshCw, onClick: () => setClicks((n) => n + 1) }]} />}
      />
      <ViewTabPanel idBase="t" value={view}>{view}</ViewTabPanel>
      <output data-url>{`${location.pathname}${location.search}`}</output>
      <output data-clicks>{clicks}</output>
    </>
  );
}

test("TASK-2173 ViewTabs: real tabs, no dropdown, history-backed views, keyboard focus, toolbar beside", async () => {
  const router = createMemoryRouter([{ path: "/tools/approvals", element: <Harness /> }],
    { initialEntries: ["/tools/approvals?tab=operations&job=9"] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => root.render(<RouterProvider router={router} />));
  const q = <T extends Element>(sel: string) => host.querySelector(sel) as unknown as T;
  const tabs = () => Array.from(host.querySelectorAll('[role="tab"]')) as unknown as HTMLButtonElement[];

  // Deep link lands on its view; every view is a visible labelled tab, never a combobox.
  assert.equal(q('[role="tablist"]').getAttribute("aria-label"), "Approvals views");
  assert.deepEqual(tabs().map((t) => t.textContent), ["pending0", "rules", "operations", "releases", "audit"]);
  assert.ok(host.querySelector('[role="combobox"], select') === null, "no dropdown");
  const selected = tabs().find((t) => t.getAttribute("aria-selected") === "true")!;
  assert.equal(selected.textContent, "operations");
  assert.equal(selected.tabIndex, 0);
  assert.ok(tabs().filter((t) => t !== selected).every((t) => t.tabIndex === -1), "roving tabindex");
  const panel = q('[role="tabpanel"]');
  assert.equal(panel.getAttribute("aria-labelledby"), selected.id);
  assert.equal(selected.getAttribute("aria-controls"), panel.id);

  // Arrow keys move focus without switching (manual activation); Enter-click switches.
  await act(async () => { selected.focus(); selected.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
  assert.equal(document.activeElement?.textContent, "releases");
  assert.match(q("[data-url]").textContent!, /tab=operations/);
  await act(async () => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })); });
  assert.equal(document.activeElement?.textContent, "audit");
  await act(async () => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
  assert.equal(document.activeElement?.textContent, "pending0", "wraps");
  await act(async () => { tabs()[1].click(); });
  assert.equal(q("[data-url]").textContent, "/tools/approvals?tab=rules", "view-scoped job param dropped");
  assert.equal(panel.textContent, "rules");

  // Back and Forward restore the view.
  await act(async () => { await router.navigate(-1); });
  assert.equal(q("[data-url]").textContent, "/tools/approvals?tab=operations&job=9");
  assert.equal(q('[role="tabpanel"]').textContent, "operations");
  await act(async () => { await router.navigate(1); });
  assert.equal(q('[role="tabpanel"]').textContent, "rules");

  // The toolbar is a separate labelled toolbar, outside the tablist.
  const toolbar = q('[role="toolbar"]');
  assert.equal(toolbar.getAttribute("aria-label"), "Approvals actions");
  assert.equal(q('[role="tablist"]').contains(toolbar), false);
  await act(async () => { (toolbar.querySelector("button") as unknown as HTMLButtonElement).click(); });
  assert.equal(q("[data-clicks]").textContent, "1");

  await act(async () => root.unmount());
  host.remove();
});
