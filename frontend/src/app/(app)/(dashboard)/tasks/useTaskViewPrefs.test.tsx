import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { create } from "zustand";
import { MemoryRouter } from "react-router-dom";

// TASK-1386: the /tasks views' saved options are per user, a link's params
// win, and the old global values are imported once by their claimed owner.
const win = new Window({ url: "http://localhost/tasks" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, localStorage: { configurable: true, value: win.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const useAppStore = create<{ selectedUser: string }>(() => ({ selectedUser: "a" }));
mock.module("@/app/useAppStore", { namedExports: { useAppStore } });

/** A stand-in preferences provider: one server store per user. */
const server: Record<string, Record<string, unknown>> = {};
const prefsState = create<{ loading: boolean; rev: number }>(() => ({ loading: true, rev: 0 }));
const initialized: { user: string; key: string; value: unknown }[] = [];
mock.module("@/lib/preferences", {
  namedExports: {
    usePreferences: () => {
      const user = useAppStore((s) => s.selectedUser);
      const loading = prefsState((s) => s.loading);
      const rev = prefsState((s) => s.rev);
      const bump = () => prefsState.setState((s) => ({ rev: s.rev + 1 }));
      return React.useMemo(() => ({
        get: (key: string, d: unknown) => (loading ? d : server[user]?.[key] ?? d),
        set: (key: string, value: unknown) => { (server[user] ??= {})[key] = value; bump(); },
        remove: () => undefined,
        owner: loading ? null : user,
        loading,
        loadError: false,
        initialize: async (key: string, value: unknown) => {
          initialized.push({ user, key, value });
          (server[user] ??= {})[key] ??= value;
          bump();
          return server[user][key];
        },
      // eslint-disable-next-line react-hooks/exhaustive-deps
      }), [user, loading, rev]);
    },
  },
});

let ctx: typeof import("./TasksViewContext");
let all: typeof import("./all/allTasksView");
let hook: typeof import("./useTaskViewPrefs");
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ctx = await import("./TasksViewContext");
  all = await import("./all/allTasksView");
  hook = await import("./useTaskViewPrefs");
  ({ createRoot } = await import("react-dom/client"));
});

beforeEach(() => {
  for (const k of Object.keys(server)) delete server[k];
  initialized.length = 0;
  win.localStorage.clear();
  useAppStore.setState({ selectedUser: "a" });
  prefsState.setState({ loading: true });
  all.useAllTasksView.setState({ filters: { ...all.DEFAULT_FILTERS } });
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

function mount(url: string) {
  const seen: { view?: ReturnType<typeof ctx.useTasksView> } = {};
  function Probe() { seen.view = ctx.useTasksView(); return null; }
  const root = createRoot(win.document.createElement("div") as unknown as Element);
  act(() => root.render(
    <MemoryRouter initialEntries={[url]}><ctx.TasksViewProvider><Probe /></ctx.TasksViewProvider></MemoryRouter>,
  ));
  return { seen, root };
}

test("pickSavedView: server wins once loaded; before that the user's copy; legacy only fills gaps", () => {
  assert.equal(hook.pickSavedView(undefined, "local", "legacy"), "local");
  assert.equal(hook.pickSavedView(undefined, null, "legacy"), "legacy");
  assert.equal(hook.pickSavedView("server", "local", "legacy"), "server");
  assert.equal(hook.pickSavedView(null, "local", "legacy"), "legacy");
  assert.equal(hook.pickSavedView(null, "local", null), null);
});

test("readers keep only valid values; the search is never saved", () => {
  assert.deepEqual(all.readAllTasksPrefs({ status: "bogus", project: "p1", query: "x", priority: "all" }), { project: "p1" });
  assert.equal(all.readAllTasksPrefs("nope"), null);
  assert.deepEqual(ctx.readRelayPrefs({ mode: "grid", filter: "nope", grid: { cols: 99, rows: 1 } }),
    { ...ctx.DEFAULT_RELAY_PREFS, mode: "grid", grid: { cols: 6, rows: 1 } });
});

test("legacy readers: null when nothing is stored; old JSON strings and the pre-TASK-1539 count carry over", () => {
  const store = (o: Record<string, string>) => ({ getItem: (k: string) => o[k] ?? null });
  assert.equal(all.readLegacyAllTasksPrefs(store({})), null);
  assert.deepEqual(all.readLegacyAllTasksPrefs(store({ "tasks-grid-status": "\"closed\"", "tasks-grid-search": "\"x\"" })), { status: "closed" });
  assert.equal(ctx.readLegacyRelayPrefs(store({})), null);
  const relay = ctx.readLegacyRelayPrefs(store({ "relay-page-mode": "grid", "relay-grid-card-count": "4" }));
  assert.equal(relay?.mode, "grid");
  assert.equal(relay!.grid.cols * relay!.grid.rows >= 4, true);
});

test("URL params win over saved filters, on each view's own route only", () => {
  const url = new URLSearchParams("status=all&q=board&project=p2&status2=x");
  assert.deepEqual(all.openingAllTasksFilters({ status: "closed", project: "p1", bot: "byte" }, all.allTasksUrlFilters(url)),
    { ...all.DEFAULT_FILTERS, status: "all", project: "p2", bot: "byte", query: "board" });
  assert.deepEqual(ctx.relayUrlPrefs(new URLSearchParams("mode=grid&filter=bad")), { mode: "grid" });
});

test("Relay: per-user server prefs, user switch isolation, and a link beats the saved view", { timeout: 5000 }, async () => {
  server.a = { [ctx.RELAY_PREFS_KEY]: { mode: "grid", filter: "working" } };
  server.b = {};
  const { seen, root } = mount("/tasks/relay");
  act(() => prefsState.setState({ loading: false }));
  await settle();
  assert.equal(seen.view!.mode, "grid");
  assert.equal(seen.view!.timelineFilter, "working");

  act(() => seen.view!.setTimeRange("6h"));
  assert.equal((server.a[ctx.RELAY_PREFS_KEY] as { range: string }).range, "6h");

  // B sees defaults, not A's view, and B's change stays B's.
  act(() => useAppStore.setState({ selectedUser: "b" }));
  await settle();
  assert.equal(seen.view!.mode, "split");
  assert.equal(seen.view!.timeRange, "all");
  act(() => seen.view!.setMode("grid"));
  act(() => useAppStore.setState({ selectedUser: "a" }));
  await settle();
  assert.equal(seen.view!.timeRange, "6h");
  assert.equal((server.b[ctx.RELAY_PREFS_KEY] as { mode: string }).mode, "grid");
  act(() => root.unmount());

  const linked = mount("/tasks/relay?filter=complete");
  await settle();
  assert.equal(linked.seen.view!.timelineFilter, "complete");
  assert.equal(linked.seen.view!.mode, "grid", "saved fields the link doesn't name still apply");
  assert.equal((server.a[ctx.RELAY_PREFS_KEY] as { filter: string }).filter, "working", "opening a link saves nothing");
  act(() => linked.root.unmount());
});

test("All Tasks: per-user filters, URL wins, edits save without the search", { timeout: 5000 }, async () => {
  server.a = { [all.ALL_TASKS_PREFS_KEY]: { status: "closed", bot: "byte" } };
  server.b = {};
  const { root } = mount("/tasks/all?bot=vex");
  act(() => prefsState.setState({ loading: false }));
  await settle();
  const state = () => all.useAllTasksView.getState();
  assert.equal(state().filters.status, "closed");
  assert.equal(state().filters.bot, "vex");

  act(() => state().setFilter("query", "secret"));
  act(() => state().setFilter("priority", "HIGH"));
  assert.deepEqual(server.a[all.ALL_TASKS_PREFS_KEY], { status: "closed", bot: "vex", priority: "HIGH" });

  act(() => useAppStore.setState({ selectedUser: "b" }));
  await settle();
  assert.equal(state().filters.status, "open");
  assert.equal(state().filters.priority, "all");
  assert.equal(state().filters.bot, "vex", "the link still applies for the next user");
  act(() => root.unmount());
});

test("a user's first pick on a linked page sticks: the link never returns over it (no saved record yet)", { timeout: 5000 }, async () => {
  server.a = {};
  const relay = mount("/tasks/relay?filter=complete");
  act(() => prefsState.setState({ loading: false }));
  await settle();
  assert.equal(relay.seen.view!.timelineFilter, "complete");
  act(() => relay.seen.view!.setTimelineFilter("working"));
  await settle();
  assert.equal(relay.seen.view!.timelineFilter, "working");
  act(() => relay.root.unmount());

  const grid = mount("/tasks/all?status=closed");
  await settle();
  const state = () => all.useAllTasksView.getState();
  assert.equal(state().filters.status, "closed");
  act(() => state().setFilter("status", "all"));
  await settle();
  assert.equal(state().filters.status, "all");
  act(() => grid.root.unmount());
});

test("a save from another tab or device reaches this view; this tab's next change does not overwrite it", { timeout: 5000 }, async () => {
  server.a = { [ctx.RELAY_PREFS_KEY]: { filter: "working" }, [all.ALL_TASKS_PREFS_KEY]: { bot: "byte" } };
  const { seen, root } = mount("/tasks/relay?filter=complete");
  act(() => prefsState.setState({ loading: false }));
  await settle();
  assert.equal(seen.view!.timelineFilter, "complete", "the link wins on open");
  const external = () => prefsState.setState((s) => ({ rev: s.rev + 1 }));
  act(() => { server.a[ctx.RELAY_PREFS_KEY] = { filter: "working", range: "6h" }; external(); });
  await settle();
  assert.equal(seen.view!.timeRange, "6h");
  assert.equal(seen.view!.timelineFilter, "working", "a newer saved choice beats the link");
  act(() => seen.view!.setSort(seen.view!.sort === "modified" ? "botbar" : "modified"));
  assert.equal((server.a[ctx.RELAY_PREFS_KEY] as { range: string }).range, "6h");

  const state = () => all.useAllTasksView.getState();
  act(() => state().setFilter("query", "keep me"));
  act(() => { server.a[all.ALL_TASKS_PREFS_KEY] = { bot: "vex", status: "closed" }; external(); });
  await settle();
  assert.equal(state().filters.bot, "vex");
  assert.equal(state().filters.status, "closed");
  assert.equal(state().filters.query, "keep me", "the unsaved search stays");
  act(() => root.unmount());
});

test("legacy cleanup next to a saved record never brings a link back over the user's pick", { timeout: 5000 }, async () => {
  win.localStorage.setItem("bawthub-legacy-preference-owner-v1", "a");
  win.localStorage.setItem("relay-timeline-filter", "working");
  server.a = { [ctx.RELAY_PREFS_KEY]: { filter: "working" } };
  const { seen, root } = mount("/tasks/relay?filter=complete");
  act(() => prefsState.setState({ loading: false }));
  assert.equal(seen.view!.timelineFilter, "complete");
  act(() => seen.view!.setTimelineFilter("all"));
  await settle(); await settle();
  assert.equal(win.localStorage.getItem("relay-timeline-filter"), null, "legacy key cleaned up");
  assert.equal(seen.view!.timelineFilter, "all");
  act(() => root.unmount());
});

test("legacy values: imported once by their claimed owner, then removed; another user never gets them", { timeout: 5000 }, async () => {
  win.localStorage.setItem("bawthub-legacy-preference-owner-v1", "a");
  win.localStorage.setItem("relay-page-mode", "grid");
  win.localStorage.setItem("tasks-grid-status", "\"closed\"");
  server.a = {}; server.b = {};

  useAppStore.setState({ selectedUser: "b" });
  const { seen, root } = mount("/tasks/relay");
  act(() => prefsState.setState({ loading: false }));
  await settle();
  assert.equal(seen.view!.mode, "split", "B is not the claimed owner");
  assert.equal(initialized.length, 0);
  assert.equal(win.localStorage.getItem("relay-page-mode"), "grid");

  act(() => useAppStore.setState({ selectedUser: "a" }));
  await settle(); await settle();
  assert.equal(seen.view!.mode, "grid");
  assert.equal(all.useAllTasksView.getState().filters.status, "closed");
  assert.deepEqual(initialized.map((i) => `${i.user}:${i.key}`).sort(), [`a:${all.ALL_TASKS_PREFS_KEY}`, `a:${ctx.RELAY_PREFS_KEY}`]);
  assert.equal(win.localStorage.getItem("relay-page-mode"), null);
  assert.equal(win.localStorage.getItem("tasks-grid-status"), null);
  act(() => root.unmount());
});
