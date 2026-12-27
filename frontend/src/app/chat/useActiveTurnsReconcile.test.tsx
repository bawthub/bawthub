import assert from "node:assert/strict";
import { afterEach, before, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let useActiveTurnsReconcile: typeof import("./useActiveTurnsReconcile").useActiveTurnsReconcile;
let useChatStore: typeof import("./useChatStore").useChatStore;
let useRunningTurnsKnown: typeof import("@/lib/runningTurnsKnown").useRunningTurnsKnown;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ useActiveTurnsReconcile } = await import("./useActiveTurnsReconcile"));
  ({ useChatStore } = await import("./useChatStore"));
  ({ useRunningTurnsKnown } = await import("@/lib/runningTurnsKnown"));
  ({ createRoot } = await import("react-dom/client"));
});

const originalFetch = globalThis.fetch;
let root: Root | null = null;
const noop = () => {};
function Host() { useActiveTurnsReconcile({ onServerActiveBots: noop }); return null; }

async function load(answer: () => Response) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  globalThis.fetch = async () => { await held; return answer(); };
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, liveTurnInfo: {}, turnCompletions: {} });
  useRunningTurnsKnown.setState({ known: false });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root!.render(<Host />); });
  return async () => { await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve)); }); };
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  globalThis.fetch = originalFetch;
});

test("running turns are known only once the server has listed them", async () => {
  const arrive = await load(() => Response.json({ turns: [{ id: "turn_a", bot_id: "bot_a", ended_at: null, status: "streaming" }] }));
  assert.equal(useRunningTurnsKnown.getState().known, false);
  await arrive();
  assert.equal(useRunningTurnsKnown.getState().known, true);
  assert.deepEqual(useChatStore.getState().activeTurnsByBot, { bot_a: ["turn_a"] });
});

test("a list that couldn't be read leaves them unknown", async () => {
  const arrive = await load(() => new Response("no", { status: 502 }));
  await arrive();
  assert.equal(useRunningTurnsKnown.getState().known, false);
});
