import { mountTest } from "@/lib/testing/mountTest";
import { until } from "@/lib/testing/until";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { win } from "@/lib/testing/dom";
import { DEFAULT_NAVIGATION_PAYLOAD } from "@/lib/navigation/home";

// The real one keeps a ten-minute timer that would hold the test open.
const roster = { bots: [], isLoading: false };
mock.module("@/lib/useBots", { namedExports: { useBots: () => roster } });

let Dispatcher: typeof import("./NavigationShortcutDispatcher").default;
before(async () => {
  Object.assign(globalThis, { Element: win.Element });
  ({ default: Dispatcher } = await import("./NavigationShortcutDispatcher"));
});

test("leaving the page halfway through a two-key shortcut drops the hint and the first key", async (t) => {
  const navigation = {
    ...DEFAULT_NAVIGATION_PAYLOAD,
    shortcuts: [{ id: "s", chord: "KeyG KeyX", target: { kind: "PATH", path: "/users" }, enabled: true, source: "USER" }],
  };
  t.mock.method(globalThis, "fetch", async () => Response.json(navigation));
  let go!: (path: string) => void;
  function Go() { go = useNavigate(); return null; }
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const { host } = await mountTest(
    <QueryClientProvider client={client}><MemoryRouter initialEntries={["/tasks"]}><Dispatcher /><Go /></MemoryRouter></QueryClientProvider>,
  );
  await until(() => JSON.stringify(client.getQueriesData({})).includes("KeyG KeyX"));
  await until(() => true); // one more turn: the page hears of the loaded menu on a timer
  const hint = () => host.querySelector("[aria-live]")?.textContent ?? null;
  await act(async () => { win.document.body.dispatchEvent(new win.KeyboardEvent("keydown", { key: "g", code: "KeyG", bubbles: true, cancelable: true })); });
  assert.match(hint() ?? "", /G/i);
  await act(async () => go("/repos"));
  assert.equal(hint(), null);
});
