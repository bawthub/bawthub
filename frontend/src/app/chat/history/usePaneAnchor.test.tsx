import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { isUrlChatPane, messageAnchorUrl, usePaneAnchor } from "./usePaneAnchor";
import { useFollowLatest } from "./useFollowLatest";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

type Pane = { id: string; scope: string; ownsUrl: boolean };
type Api = ReturnType<typeof usePaneAnchor> & { follow: () => void };

async function mount() {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let panes: Pane[] = [
    { id: "route", scope: "viewer/main/thread-a", ownsUrl: true },
    { id: "pin", scope: "viewer/pinned/continuous", ownsUrl: false },
    { id: "extra", scope: "viewer/extra/continuous", ownsUrl: false },
  ];
  const values = new Map<string, Api>();
  const cancellations = new Map<string, number>();
  let location = "";
  let navigate!: ReturnType<typeof useNavigate>;
  function PaneFixture({ pane }: { pane: Pane }) {
    const anchor = usePaneAnchor(pane);
    const follow = useFollowLatest({
      anchorMessageId: anchor.anchorMessageId,
      clearAnchor: anchor.clearAnchor,
      hasMoreNewer: false,
      cancelHistoryRequests: () => cancellations.set(pane.id, (cancellations.get(pane.id) ?? 0) + 1),
      loadRecentHistory: async () => {},
      unlockAndFollow: () => {},
    });
    values.set(pane.id, { ...anchor, follow });
    return null;
  }
  function Fixture() {
    const current = useLocation();
    location = current.pathname + current.search;
    navigate = useNavigate();
    return panes.map(pane => <PaneFixture key={pane.id} pane={pane} />);
  }
  const render = async () => act(async () => root.render(
    <MemoryRouter initialEntries={["/chat/main/thread-a?message=route-anchor&keep=1"]}>
      <Fixture />
    </MemoryRouter>,
  ));
  await render();
  return {
    api: (id: string) => values.get(id)!,
    get location() { return location; },
    cancellations,
    go: async (delta: number) => act(async () => navigate(delta)),
    update: async (id: string, props: Partial<Pane>) => {
      panes = panes.map(p => p.id === id ? { ...p, ...props } : p);
      await render();
    },
    cleanup: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test("only a matching chat route owns URL anchors, never a pinned app-page chat", () => {
  assert.equal(isUrlChatPane("/chat/main/thread-a", "main", "main"), true);
  assert.equal(isUrlChatPane("/chat", "main", "main"), true);
  assert.equal(isUrlChatPane("/chat/main", "pinned", "main"), false);
  assert.equal(isUrlChatPane("/tasks/board", "main", "main"), false);
  assert.equal(isUrlChatPane("/settings", "main", "main"), false);
});

test("anchor URLs retain the thread and unrelated query values", () => {
  assert.equal(messageAnchorUrl("/chat/main/thread-a", new URLSearchParams("keep=1&message=old&part=question"), "next"),
    "/chat/main/thread-a?keep=1&message=next");
  assert.equal(messageAnchorUrl("/chat/main/thread-a", new URLSearchParams("message=old"), null),
    "/chat/main/thread-a");
});

test("URL pane keeps browser back/forward while pinned panes ignore its anchor", async () => {
  const ui = await mount();
  try {
    assert.equal(ui.api("route").anchorMessageId, "route-anchor");
    assert.equal(ui.api("pin").anchorMessageId, null);
    await act(async () => ui.api("route").navigateToMessage("next"));
    assert.equal(ui.location, "/chat/main/thread-a?message=next&keep=1");
    await ui.go(-1);
    assert.equal(ui.api("route").anchorMessageId, "route-anchor");
    await ui.go(1);
    assert.equal(ui.api("route").anchorMessageId, "next");
    assert.equal(ui.api("pin").anchorMessageId, null);
  } finally { await ui.cleanup(); }
});

test("a pinned message/prompt/task jump and Now stay local and cancel old writers", async () => {
  const ui = await mount();
  try {
    const originalUrl = ui.location;
    for (const id of ["conversation-first", "prompt-id", "task-turn-id"]) {
      await act(async () => ui.api("pin").navigateToMessage(id));
      assert.equal(ui.api("pin").anchorMessageId, id);
      assert.equal(ui.api("route").anchorMessageId, "route-anchor");
      assert.equal(ui.api("extra").anchorMessageId, null);
      assert.equal(ui.location, originalUrl);
    }
    await act(async () => ui.api("pin").follow());
    assert.equal(ui.api("pin").anchorMessageId, null);
    assert.equal(ui.cancellations.get("pin"), 1);
    assert.equal(ui.location, originalUrl);
  } finally { await ui.cleanup(); }
});

test("a same-scope pane role round trip discards its previous pinned anchor", async () => {
  const ui = await mount();
  try {
    await act(async () => ui.api("pin").navigateToMessage("old-pin"));
    await ui.update("pin", { ownsUrl: true });
    assert.equal(ui.api("pin").anchorMessageId, "route-anchor");
    await ui.update("pin", { ownsUrl: false });
    assert.equal(ui.api("pin").anchorMessageId, null);
    await act(async () => ui.api("pin").navigateToMessage("new-pin"));
    assert.equal(ui.api("pin").anchorMessageId, "new-pin");
    assert.equal(ui.api("route").anchorMessageId, "route-anchor");
  } finally { await ui.cleanup(); }
});

test("local anchors do not leak across bot/user/thread scopes or URL ownership", async () => {
  const ui = await mount();
  try {
    await act(async () => ui.api("pin").navigateToMessage("local"));
    await ui.update("pin", { scope: "other-viewer/pinned/continuous" });
    assert.equal(ui.api("pin").anchorMessageId, null);
    await act(async () => ui.api("pin").navigateToMessage("other-local"));
    await ui.update("pin", { scope: "other-viewer/pinned/thread-b" });
    assert.equal(ui.api("pin").anchorMessageId, null);
    await ui.update("pin", { ownsUrl: true });
    assert.equal(ui.api("pin").anchorMessageId, "route-anchor");
    await ui.update("pin", { ownsUrl: false });
    assert.equal(ui.api("pin").anchorMessageId, null);
  } finally { await ui.cleanup(); }
});
