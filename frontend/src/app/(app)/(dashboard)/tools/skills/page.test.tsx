import assert from "node:assert/strict";
import test, { before, mock, type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import type { SkillCatalogEntry } from "@/app/tools/skills/api";

const window = new Window({ url: "http://localhost/tools/skills" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("@/app/tools/useToolsContext", { namedExports: { useToolsContext: () => ({ selectedUser: "fixture-user" }) } });
mock.module("@/app/tools/useBotTagCatalog", { namedExports: { useBotTagCatalog: () => ({ data: [{ slug: "coder", name: "Coder", kind: "role" }] }) } });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [] }) } });
mock.module("@/lib/bots/useBotColors", { namedExports: { useBotColors: () => ({}) } });
mock.module("@/lib/bots/BotAvatar", { namedExports: { BotAvatar: () => null } });
mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null });
mock.module("@/app/chat/HighlightedCode", { defaultExport: ({ code }: { code: string }) => <code>{code}</code> });
mock.module("@/lib/MarkdownRenderer", { namedExports: { RichMarkdown: ({ content }: { content: string }) => <div>{content}</div> } });
let SkillsPage: typeof import("./page").default;
let ToolsToolbar: typeof import("@/app/tools/ToolsToolbar").default;
let ToolsViews: typeof import("@/app/tools/ToolsToolbar").ToolsViews;
let useToolsOptions: typeof import("@/app/tools/toolsPageControls").useToolsOptions;
let createRoot: typeof import("react-dom/client").createRoot;
let ViewportOverlay: typeof import("@/lib/ui").ViewportOverlay;
before(async () => {
  ({ default: SkillsPage } = await import("./page"));
  ({ default: ToolsToolbar, ToolsViews } = await import("@/app/tools/ToolsToolbar"));
  ({ useToolsOptions } = await import("@/app/tools/toolsPageControls"));
  ({ createRoot } = await import("react-dom/client"));
  ({ ViewportOverlay } = await import("@/lib/ui"));
});
const Event = window.Event as unknown as typeof globalThis.Event;
const KeyboardEvent = window.KeyboardEvent as unknown as typeof globalThis.KeyboardEvent;
const MouseEvent = window.MouseEvent as unknown as typeof globalThis.MouseEvent;
const skills: SkillCatalogEntry[] = ["Alpha", "Beta", "Gamma"].map((name, index) => ({
  ref: name.toLowerCase(), name, description: `Fixture skill ${name}`, source: "fixture", token_estimate: (index + 1) * 100,
  content_sha: null, file_count: 2, global_mode: null, assignments: { bot: 0, tag: 0 },
}));
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
async function click(element: HTMLElement) { assert.ok(element); await act(async () => { element.focus(); element.click(); }); }
function key(element: Element, value: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key: value, shiftKey, bubbles: true, cancelable: true });
  element.dispatchEvent(event); return event;
}
const button = (root: ParentNode, name: string) => Array.from(root.querySelectorAll<HTMLButtonElement>("button"))
  .find((item) => item.textContent === name)!;

async function mount(t: TestContext, initial = "/bots/skills?keep=yes", scenario: { catalogError?: boolean; catalogPending?: boolean; botsPending?: boolean; bots?: object[] } = {}) {
  useToolsOptions.setState({ pages: {} });
  const writes: { url: string; options?: RequestInit }[] = [];
  let complete: ((response: Response) => void) | null = null;
  let held = false, nested = false;
  let catalog = structuredClone(skills);
  t.mock.method(globalThis, "fetch", async (input: unknown, options?: RequestInit) => {
    const url = String(input);
    if (options?.method && options.method !== "GET") {
      writes.push({ url, options });
      if (held) return new Promise<Response>((resolve) => { complete = resolve; });
      return Response.json({});
    }
    if (url.endsWith("/v1/skills")) {
      if (scenario.catalogPending) return new Promise<Response>(() => {});
      if (scenario.catalogError) return Response.json({ detail: "Catalog unavailable" }, { status: 503 });
      return Response.json({ data: catalog });
    }
    if (url.includes("/assignments")) return Response.json({ data: [] });
    if (url.endsWith("/bots") && scenario.botsPending) return new Promise<Response>(() => {});
    if (url.endsWith("/bots")) return Response.json({ caps: { per_skill: 1000, total: 10000 }, tags_available: true, bots: scenario.bots ?? [] });
    if (url.endsWith("/tree")) return Response.json({ ref: "alpha", files: [{ path: "SKILL.md", size: 20 }, { path: "extra.md", size: 10 }],
      provenance: { source: "fixture", path: "alpha", repo: "fixture-repo", repo_path: "skills/alpha", commit: "123456789", committed_at: null } });
    if (url.includes("/file?")) return Response.json({ ref: "alpha", path: "SKILL.md", size: 20, text: "# Fixture source\nRead-only skill." });
    throw new Error(`Unexpected fixture request ${url}`);
  });
  const host = document.createElement("div"); document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const router = createMemoryRouter([{ path: "/bots/skills", element: <div className="workspace-route-pane app-scroll-container">
    <div aria-label="Skills header"><ToolsViews pathname="/bots/skills" />
      <div role="toolbar" aria-label="Skills options"><ToolsToolbar pathname="/bots/skills" /></div></div>
    <SkillsPage />
  </div> }], { initialEntries: [initial] });
  const root = createRoot(host);
  const render = () => act(async () => root.render(<QueryClientProvider client={client}>
    <RouterProvider router={router} />
    {nested && <ViewportOverlay role="dialog" aria-label="Nested fixture" onClose={() => { nested = false; void render(); }}><button>Nested close</button></ViewportOverlay>}
  </QueryClientProvider>));

  await render(); await settle(); await settle();

  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]:not([aria-label="Nested fixture"])');
  const list = () => host.querySelector<HTMLElement>('[aria-label="Skill list"]')!;
  const toolbar = () => host.querySelector<HTMLElement>('[aria-label="Skills options"]')!;
  const sort = () => toolbar().querySelector<HTMLButtonElement>('[role="combobox"]')!;
  const row = (name: string) => Array.from(list().querySelectorAll<HTMLButtonElement>("li > button"))
    .find((item) => item.textContent?.includes(name))!;
  return {
    host, client, router, writes, dialog, list, row, toolbar, sort,
    sortBySize: async () => {
      await click(sort());
      const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(item => item.textContent === "Size");
      assert.ok(option); await click(option);
    },
    pane: () => host.querySelector<HTMLElement>(".app-scroll-container")!,
    navigate: (to: string | number) => act(async () => { if (typeof to === "number") await router.navigate(to); else await router.navigate(to); }),
    open: async (name = "Alpha") => { await click(row(name)); await settle(); },
    nested: async () => { nested = true; await render(); },
    hold: () => { held = true; },
    finish: async (response: Response) => { assert.ok(complete); await act(async () => { complete!(response); }); await settle(); await settle(); },
    refresh: async (rows = catalog) => { catalog = rows; await act(async () => { await client.invalidateQueries({ queryKey: ["skills"] }); }); await settle(); },
    cleanup: async () => { complete?.(Response.json({})); await act(async () => root.unmount()); router.dispose(); client.clear(); host.remove(); },
  };
}

test("one persistent full-width catalog and one portaled dialog; read/close never writes and preserves real pane owner", async t => {
  const ui = await mount(t);
  try {
    const list = ui.list(), pane = ui.pane(), trigger = ui.row("Alpha"), search = ui.toolbar().querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(search, "Fixture");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await ui.sortBySize();
    // Section-bar search/filter/sort survive opening, refresh and dismissal.
    const filter = Array.from(ui.host.querySelectorAll<HTMLButtonElement>('[aria-label="Skills header"] button[role="tab"]'))
      .find(item => item.textContent?.startsWith("No exceptions"))!;
    await click(filter);
    pane.scrollTop = 420;
    for (const how of ["close", "escape", "backdrop"]) {
      await ui.open();
      const dialog = ui.dialog()!;
      assert.ok(ui.list() === list, "preserved list identity"); assert.ok(ui.pane() === pane, "preserved pane identity");
      assert.equal(list.hidden, false); assert.equal(ui.host.contains(dialog), false);
      assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
      assert.equal(pane.style.overflow, "hidden"); assert.equal(ui.host.inert, true);
      assert.match(dialog.textContent!, /read-only · edited in git/);
      assert.ok(Array.from(dialog.querySelectorAll("a")).find(link => link.textContent?.includes("Open in Repos")));
      await click(button(dialog, "raw"));
      await click(button(dialog, "Assignments"));
      assert.match(dialog.textContent!, /Changes apply to each bot at its next/);
      await click(button(dialog, "Files"));
      assert.equal(button(dialog, "raw").getAttribute("aria-pressed"), "true");
      await ui.refresh(); assert.ok(ui.list() === list, "preserved list identity"); assert.ok(ui.dialog() === dialog, "preserved dialog identity");
      if (how === "close") await click(button(dialog, "Close"));
      if (how === "escape") await act(async () => { key(dialog, "Escape"); });
      if (how === "backdrop") {
        // The labelled panel is inside the portaled backdrop, not the click target.
        const backdrop = dialog.parentElement!;
        await act(async () => {
          dialog.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          dialog.click();
        });
        assert.ok(ui.dialog() === dialog, "a click inside the panel must not dismiss it");
        await act(async () => {
          backdrop.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          backdrop.click();
        });
      }
      assert.ok(ui.dialog() === null); assert.ok(document.activeElement === trigger, "focus returns to trigger");
      assert.equal(pane.style.overflow, ""); assert.equal(pane.scrollTop, 420); assert.equal(ui.host.inert, false);
      assert.equal(search.value, "Fixture"); assert.equal(ui.sort().textContent, "Size");
      assert.equal(filter.getAttribute("aria-selected"), "true");
      assert.ok(ui.row("Gamma").compareDocumentPosition(ui.row("Alpha")) & window.Node.DOCUMENT_POSITION_FOLLOWING);
      assert.equal(ui.router.state.location.search, "?keep=yes");
    }
    assert.deepEqual(ui.writes, []);
  } finally { await ui.cleanup(); }
});

test("each bot's exceptions come with the one bots request", async t => {
  // A request for a single bot's view would throw as unexpected.
  const ui = await mount(t, undefined, { bots: [
    { slug: "hidden", locked: true },
    { slug: "helper", locked: false, view: { slug: "helper", locked: false, tags: [], entries: [
      { ref: "alpha", mode: "disable", origin: "bot", applied: true },
    ] } },
  ] });
  try {
    assert.match(ui.row("Alpha").textContent!, /1 off/);
    assert.match(ui.row("Beta").textContent!, /Same for every bot/);
  } finally { await ui.cleanup(); }
});

test("until the bots are read, no skill is called the same for every bot and no count is shown", async t => {
  const ui = await mount(t, undefined, { botsPending: true });
  try {
    assert.match(ui.row("Alpha").textContent!, /Checking bots…/);
    const filters = ui.host.querySelector('[aria-label="Skills header"]')!.textContent!;
    assert.match(filters, /All 3/);
    assert.doesNotMatch(filters, /(Injected|Disabled|No exceptions) \d/);
  } finally { await ui.cleanup(); }
});

test("direct links, unknown refs, explicit close and Back/Forward preserve unrelated parameters and stable catalog", async t => {
  const ui = await mount(t, "/bots/skills?keep=yes&skill=alpha");
  try {
    const list = ui.list();
    assert.match(ui.dialog()!.getAttribute("aria-label")!, /Alpha/);
    await click(button(ui.dialog()!, "Done"));
    assert.equal(ui.router.state.location.search, "?keep=yes"); assert.ok(ui.dialog() === null);
    await ui.navigate(-1); assert.match(ui.dialog()!.getAttribute("aria-label")!, /Alpha/);
    await ui.navigate(1); assert.ok(ui.dialog() === null);
    await ui.navigate("/bots/skills?keep=yes&skill=missing");
    assert.match(ui.dialog()!.textContent!, /Skill not found: missing/);
    await click(button(ui.dialog()!, "Close"));
    assert.ok(ui.list() === list, "preserved list identity"); assert.equal(ui.router.state.location.search, "?keep=yes");
    await ui.open("Beta"); await ui.navigate(-1); assert.ok(ui.dialog() === null);
    await ui.navigate(1); assert.match(ui.dialog()!.getAttribute("aria-label")!, /Beta/);
    assert.deepEqual(ui.writes, []);
  } finally { await ui.cleanup(); }
});

test("Tab contains header/body/footer focus; nested/consumed Escape doesn't dismiss; focus returns to catalog", async t => {
  const ui = await mount(t);
  try {
    await ui.open(); const dialog = ui.dialog()!, close = button(dialog, "Close"), done = button(dialog, "Done");
    await act(async () => { done.focus(); assert.equal(key(done, "Tab").defaultPrevented, true); });
    assert.ok(document.activeElement === close, "expected focus: close");
    await act(async () => { close.focus(); key(close, "Tab", true); }); assert.ok(document.activeElement === done, "expected focus: done");
    await act(async () => { ui.row("Beta").focus(); }); assert.ok(dialog.contains(document.activeElement), "inert background cannot take focus");
    const consume = (event: globalThis.Event) => event.preventDefault();
    close.addEventListener("keydown", consume, { once: true });
    await act(async () => { key(close, "Escape"); }); assert.ok(ui.dialog() === dialog, "preserved dialog identity");
    await ui.nested();
    await act(async () => { key(document.querySelector('[aria-label="Nested fixture"] button')!, "Escape"); });
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 1); assert.ok(ui.dialog() === dialog, "preserved dialog identity");
    await click(close); assert.ok(document.activeElement === ui.row("Alpha"), "expected focus: ui.row('Alpha')");
  } finally { await ui.cleanup(); }
});

test("immediate-save payload and late error survive history navigation and local view switches; no final Save transaction", async t => {
  const ui = await mount(t);
  try {
    await ui.open(); await click(button(ui.dialog()!, "Assignments")); ui.hold();
    const modes = ui.dialog()!.querySelector<HTMLElement>('[aria-label="alpha for all bots"]')!;
    await click(button(modes, "Injected")); await settle();
    assert.equal(ui.writes.length, 1);
    assert.deepEqual(JSON.parse(String(ui.writes[0].options?.body)), {
      scope_type: "global", scope_id: "*", skill_ref: "alpha", mode: "inject", position: 0, updated_by: "fixture-user",
    });
    const dialog = ui.dialog()!;
    assert.equal(button(dialog, "Close").disabled, true); assert.equal(button(dialog, "Done").disabled, true);
    await act(async () => { key(dialog, "Escape"); }); assert.ok(ui.dialog() === dialog, "preserved dialog identity");
    await ui.navigate(-1); assert.ok(ui.dialog() === dialog, "preserved dialog identity"); assert.match(dialog.textContent!, /Navigation is waiting/);
    await ui.finish(Response.json({ detail: "Synthetic write refused" }, { status: 409 }));
    assert.ok(ui.dialog() === dialog, "preserved dialog identity"); assert.match(dialog.textContent!, /Not saved:.*Synthetic write refused/);
    await click(button(dialog, "Files")); assert.match(dialog.textContent!, /Assignment not saved/);
    await click(button(dialog, "Show error")); assert.match(dialog.textContent!, /Synthetic write refused/);
    assert.equal(button(dialog, "Close").disabled, false);
    await click(button(dialog, "Close")); assert.ok(ui.dialog() === null);
    assert.equal(ui.router.state.location.search, "?keep=yes");
    assert.equal(ui.writes.length, 1);
  } finally { await ui.cleanup(); }
});

for (const scenario of ["loading", "error"] as const) {
  test(`direct-link ${scenario} remains dismissible over the mounted catalog without writes`, async t => {
    const catalog = { catalogPending: scenario === "loading", catalogError: scenario === "error" };
    const ui = await mount(t, "/bots/skills?keep=yes&skill=alpha", catalog);
    try {
      // TASK-4224: one state at a time, never "no match" beside loading or failed.
      assert.equal(ui.list().textContent, scenario === "loading" ? "Loading skills…" : "Can't load skills: Catalog unavailableRetry");
      assert.match(ui.dialog()!.textContent!, scenario === "loading" ? /Loading skill/ : /Can't load skill: Catalog unavailable/);
      await click(button(ui.dialog()!, "Close"));
      assert.ok(ui.dialog() === null); assert.ok(ui.list());
      assert.equal(ui.router.state.location.search, "?keep=yes");
      if (scenario === "error") {
        catalog.catalogError = false;
        await click(button(ui.list(), "Retry")); await settle();
        assert.ok(ui.row("Alpha"), "Retry loads the list");
      }
      assert.deepEqual(ui.writes, []);
    } finally { await ui.cleanup(); }
  });
}

test("successful save lets pending history navigation complete and retains list/filter/sort through invalidation", async t => {
  const ui = await mount(t);
  try {
    const list = ui.list(); await ui.sortBySize(); ui.pane().scrollTop = 300;
    await ui.open(); await click(button(ui.dialog()!, "Assignments")); ui.hold();
    await click(button(ui.dialog()!.querySelector('[aria-label="alpha for all bots"]')!, "Off")); await settle();
    await ui.navigate("/bots/skills?keep=yes&skill=beta");
    assert.match(ui.dialog()!.getAttribute("aria-label")!, /Alpha/);
    await ui.finish(Response.json({}));
    assert.match(ui.dialog()!.getAttribute("aria-label")!, /Beta/);
    await click(button(ui.dialog()!, "Done"));
    assert.ok(ui.list() === list, "preserved list identity"); assert.equal(ui.pane().scrollTop, 300);
    assert.equal(ui.sort().textContent, "Size");
    assert.equal(ui.writes.length, 1);
  } finally { await ui.cleanup(); }
});
