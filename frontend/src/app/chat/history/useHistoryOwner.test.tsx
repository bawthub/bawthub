import assert from "node:assert/strict";
import test from "node:test";
import React, { act, Suspense, use } from "react";
import { Window } from "happy-dom";
import type { HistoryRequestOwner } from "./historyRequestOwner";
import { useHistoryOwner } from "./useHistoryOwner";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

async function mount() {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let owner!: HistoryRequestOwner;
  function Chat({ scope }: { scope: string }) {
    owner = useHistoryOwner(scope);
    return <p data-chat="">chat</p>;
  }
  function Sibling({ wait }: { wait: Promise<void> | null }) {
    if (wait) use(wait);
    return null;
  }
  const render = (scope: string, wait: Promise<void> | null = null) => act(async () => root.render(
    <Suspense fallback={<p>waiting</p>}><Chat scope={scope} /><Sibling wait={wait} /></Suspense>,
  ));
  return {
    render,
    get owner() { return owner; },
    get chatHidden() { return host.querySelector<HTMLElement>("[data-chat]")?.style.display === "none"; },
    unmount: () => act(async () => root.unmount()),
  };
}

test("a load survives the chat being hidden while something beside it loads", async () => {
  const ui = await mount();
  await ui.render("bot-a");
  const load = ui.owner.begin("replace")!;
  let ready!: () => void;
  const wait = new Promise<void>((resolve) => { ready = resolve; });
  await ui.render("bot-a", wait);
  assert.equal(ui.chatHidden, true, "the fixture must really hide the chat");
  assert.equal(load.isCurrent(), true);
  await act(async () => { ready(); await wait; });
  assert.equal(ui.chatHidden, false);
  assert.equal(load.isCurrent(), true);
  await ui.unmount();
});

test("changing conversation revokes the old load and leaves the new one alone", async () => {
  const ui = await mount();
  await ui.render("bot-a");
  const old = ui.owner.begin("replace")!;
  await ui.render("bot-b");
  assert.equal(old.isCurrent(), false);
  const next = ui.owner.begin("replace")!;
  await ui.render("bot-b");
  assert.equal(next.isCurrent(), true);
  await ui.unmount();
});

test("closing the chat revokes its load", async () => {
  const ui = await mount();
  await ui.render("bot-a");
  const load = ui.owner.begin("replace")!;
  await ui.unmount();
  assert.equal(load.isCurrent(), false);
});
