import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { RefreshCw } from "lucide-react";
import { MemoryRouter } from "react-router-dom";
import { useToolsControls, useToolsOptions, useToolsOption, useToolsPageControls } from "./toolsPageControls";
import { hasToolsControls, toolsPageToolbar, ToolsToolbarContent, ToolsViews } from "./ToolsToolbar";
import { ViewTabPanel } from "@/lib/ui/ViewTabs";
import { getNavPageConfig } from "@/lib/navPageConfig";

const window = new Window({ url: "http://localhost/tools/prompts" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Node: { configurable: true, value: window.Node },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("exact route map includes the section-bar pages, not their children or larger follow-ups", () => {
  // TASK-2168: Approvals and Playground views/actions moved into the page header row.
  for (const path of ["/bots/skills", "/bots/prompts", "/voice/voices", "/bots", "/ops/services", "/avatar/animations", "/settings", "/ops/schedules", "/ops/turn-logs", "/chat/history", "/studio/media", "/ops/approvals", "/bots/playground", "/avatar/bones", "/bots/memory", "/settings/integrations/google-keep"]) {
    assert.ok(toolsPageToolbar(path), path);
    assert.equal(getNavPageConfig(path).pageOwnedSubNav, false, `${path} needs the section bar host`);
  }
  for (const path of ["/ops", "/settings/models", "/avatar", "/ops/schedules/new", "/ops/turn-logs/x",
    "/settings/integrations/", "/settings/integrations/google-keep/notes"]) {
    assert.equal(toolsPageToolbar(path), undefined);
  }
});

test("a bot picker alone gives the page a header-row controls side (TASK-2168)", () => {
  assert.equal(hasToolsControls({ bot: {} }), true);
  assert.equal(hasToolsControls({}), false);
});

test("owner-CAS cleanup preserves a newer mount, and cleanup drops action closures", () => {
  const store = useToolsControls.getState();
  store.publish("/test", "old", { count: "old" });
  store.publish("/test", "new", { count: "new" });
  store.remove("/test", "old");
  assert.equal(useToolsControls.getState().pages["/test"]?.controls.count, "new");
  store.remove("/test", "new");
  assert.equal(useToolsControls.getState().pages["/test"], undefined);
});

test("UI options are isolated by exact page and field", () => {
  const store = useToolsOptions.getState();
  store.set("/skills", "query", "search");
  store.set("/skills", "sort", "size");
  store.set("/prompts", "query", "other");
  assert.deepEqual(useToolsOptions.getState().pages["/skills"], { query: "search", sort: "size" });
  assert.deepEqual(useToolsOptions.getState().pages["/prompts"], { query: "other" });
});

test("mounted page publishes current callbacks and shared options, then clears on unmount", async () => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const called: number[] = [];
  function Page({ revision }: { revision: number }) {
    const [query, setQuery] = useToolsOption<string>("/mounted", "query", "");
    useToolsPageControls("/mounted", {
      search: { label: "Search mounted", value: query, onChange: setQuery },
      actions: [{ label: "Refresh", Icon: RefreshCw, onClick: () => { called.push(revision); } }],
    });
    return <p>{query}</p>;
  }
  try {
    await act(async () => root.render(<Page revision={1} />));
    await act(async () => useToolsControls.getState().pages["/mounted"]?.controls.search?.onChange("changed"));
    assert.equal(host.textContent, "changed");
    await act(async () => root.render(<Page revision={2} />));
    useToolsControls.getState().pages["/mounted"]?.controls.actions?.[0].onClick?.();
    assert.deepEqual(called, [2]);
  } finally { await act(async () => root.unmount()); host.remove(); }
  assert.equal(useToolsControls.getState().pages["/mounted"], undefined);
});

test("toolbar labels, action guards, choice changes and folded accessible search work", async () => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  let calls = 0;
  const choices: string[] = [];
  const searches: string[] = [];
  const controls = {
    search: { label: "Search prompts", value: "", onChange: (v: string) => { searches.push(v); } },
    choices: [{
      label: "Approval view", value: "pending", segmented: true,
      options: [{ value: "pending", label: "Pending 2" }, { value: "audit", label: "Audit 3" }],
      onChange: (v: string) => { choices.push(v); },
    }],
    actions: [
      { label: "Refresh prompts", Icon: RefreshCw, onClick: () => { calls++; } },
      { label: "Blocked action", Icon: RefreshCw, disabled: true, onClick: () => { calls++; } },
    ],
  };
  try {
    await act(async () => root.render(<MemoryRouter><ToolsToolbarContent pathname="/tools/prompts" controls={controls} fold={0} /></MemoryRouter>));
    const refresh = host.querySelector<HTMLButtonElement>('[aria-label="Refresh prompts"]');
    assert.ok(refresh);
    await act(async () => refresh.click());
    assert.equal(calls, 1);
    const blocked = host.querySelector<HTMLButtonElement>('[aria-label="Blocked action"]');
    assert.ok(blocked); assert.equal(blocked.disabled, true); blocked.click();
    assert.equal(calls, 1);
    const audit = [...host.querySelectorAll("button")].find((b) => b.textContent === "Audit 3");
    assert.ok(audit); await act(async () => audit.click());
    assert.deepEqual(choices, ["audit"]);
    const input = host.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(input); assert.equal(input.placeholder, "Search prompts");
    await act(async () => root.render(<MemoryRouter><ToolsToolbarContent pathname="/tools/prompts" controls={controls} fold={3} /></MemoryRouter>));
    assert.equal(host.querySelector('[aria-label="Refresh prompts"]')?.textContent, "");
    const search = host.querySelector<HTMLButtonElement>('[aria-label="Search prompts"]');
    assert.ok(search); await act(async () => search.click());
    const expanded = host.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(expanded); assert.equal(expanded.placeholder, "Search prompts");
    const close = host.querySelector<HTMLButtonElement>('[aria-label="Close search"]');
    assert.ok(close);
    assert.equal(close.parentElement?.style.right, "var(--app-right-panel-width, 0px)");
    await act(async () => close.click());
    assert.deepEqual(searches, [""]);
    assert.ok(host.querySelector('input[type="search"]') === null);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("TASK-2168: a page's view choice renders as view tabs, never as a toolbar control or dropdown", async () => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const picked: string[] = [];
  const controls = {
    choices: [
      { label: "Schedule view", value: "list", view: true,
        options: [{ value: "list", label: "Schedules" }, { value: "runs", label: "Run log" }],
        onChange: (v: string) => { picked.push(v); } },
      { label: "Bot", value: "all", options: [{ value: "all", label: "All bots" }], onChange: () => {} },
    ],
  };
  useToolsControls.getState().publish("/ops/schedules", "fixture", controls);
  try {
    // Fully folded controls still leave the views as tabs.
    await act(async () => root.render(<MemoryRouter>
      <div data-views><ToolsViews pathname="/ops/schedules" /></div>
      <div data-controls><ToolsToolbarContent pathname="/ops/schedules" controls={controls} fold={3} /></div>
    </MemoryRouter>));
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[data-views] [role="tab"]')];
    assert.deepEqual(tabs.map((t) => t.textContent), ["Schedules", "Run log"]);
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    assert.equal(tabs[0].getAttribute("aria-controls"), null, "no panel to point at");
    assert.equal(host.querySelector('[data-views] [role="tablist"]')?.getAttribute("aria-label"), "Schedule view");
    const controlText = host.querySelector("[data-controls]")?.textContent ?? "";
    assert.ok(!controlText.includes("Run log") && !host.querySelector('[data-controls] [role="tab"]'), "views stay out of the controls");
    await act(async () => tabs[1].click());
    assert.deepEqual(picked, ["runs"]);
  } finally {
    await act(async () => root.unmount()); host.remove();
    useToolsControls.getState().remove("/ops/schedules", "fixture");
  }
});

test("TASK-2168: header-row views keep their counts and tab/panel link; views alone publish no toolbar", async () => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const viewsOnly = {
    choices: [{
      label: "Approvals views", value: "pending", view: true, panelIdBase: "approvals-view",
      options: [{ value: "pending", label: "Pending", count: 2 }, { value: "rules", label: "Rules", count: null }],
      onChange: () => {},
    }],
  };
  assert.equal(hasToolsControls(viewsOnly), false, "a views-only page gets no empty toolbar");
  assert.equal(hasToolsControls({ ...viewsOnly, actions: [{ label: "Refresh", Icon: RefreshCw }] }), true);
  useToolsControls.getState().publish("/ops/approvals", "fixture", viewsOnly);
  try {
    await act(async () => root.render(<MemoryRouter>
      <div data-views><ToolsViews pathname="/ops/approvals" /></div>
      <ViewTabPanel idBase="approvals-view" value="pending"><p>body</p></ViewTabPanel>
    </MemoryRouter>));
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[data-views] [role="tab"]')];
    assert.equal(tabs[0].textContent, "Pending2");
    assert.equal(tabs[1].textContent, "Rules");
    const panel = host.querySelector('[role="tabpanel"]');
    assert.equal(tabs[0].getAttribute("aria-controls"), panel?.id);
    assert.equal(panel?.getAttribute("aria-labelledby"), tabs[0].id);
  } finally {
    await act(async () => root.unmount()); host.remove();
    useToolsControls.getState().remove("/ops/approvals", "fixture");
  }
});
