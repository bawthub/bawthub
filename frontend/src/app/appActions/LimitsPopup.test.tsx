import { mountTest } from "@/lib/testing/mountTest";
import { until } from "@/lib/testing/until";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before, beforeEach, mock, type TestContext } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { DEFAULT_NAVIGATION_PAYLOAD } from "@/lib/navigation/home";
import { withDefaultActionShortcuts } from "@/lib/navigation/shortcuts";

const roster = { bots: [], isLoading: false };
mock.module("@/lib/useBots", { namedExports: { useBots: () => roster } });

let Dispatcher: typeof import("../NavigationShortcutDispatcher").default;
let Host: typeof import("./AppActionHost").default;
let store: typeof import("./appActionStore").useAppActionStore;
before(async () => {
  Object.assign(globalThis, {
    Element: win.Element, Node: win.Node, HTMLInputElement: win.HTMLInputElement, Event: win.Event,
    requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1; }, cancelAnimationFrame: () => {},
    ResizeObserver: class { observe() {} disconnect() {} },
  });
  ({ default: Dispatcher } = await import("../NavigationShortcutDispatcher"));
  ({ default: Host } = await import("./AppActionHost"));
  ({ useAppActionStore: store } = await import("./appActionStore"));
});
beforeEach(() => store.setState({ limitsOpen: false }));

const account = (left: number) => ({
  provider: "sample_api", display_name: "Sample API", backend: null, kind: "balance", available: true, status: "ok", error: null,
  fetched_at: 100, cached: false, limits: [], balance_supported: true,
  balance: { amount_usd: null, remaining_usd: left, used_usd: null, as_of: 100, source: "provider_reported", updated_at: 100, unpriced_turns: 0 },
});

function Go() {
  const navigate = useNavigate();
  return <button type="button" data-go onClick={() => navigate("/tasks")}>Tasks</button>;
}

async function chat(t: TestContext, usage: () => Response | Promise<Response>) {
  const navigation = { ...DEFAULT_NAVIGATION_PAYLOAD, shortcuts: withDefaultActionShortcuts([]) };
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/chat/proxy/v1/usage")) return usage();
    if (url === "/api/admin-access") return Response.json({ isAdmin: false });
    if (url.includes("navigation")) return Response.json(navigation);
    return Response.json({});
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  client.setQueryData(["runtime-settings", "global"], { settings: [{ key: "inactive_usage_providers", value: [] }] });
  const { host } = await mountTest(
    <QueryClientProvider client={client}><MemoryRouter initialEntries={["/chat/sample"]}>
      <Dispatcher /><Host /><Go /><textarea defaultValue="half a thought" />
    </MemoryRouter></QueryClientProvider>,
  );
  await until(() => JSON.stringify(client.getQueriesData({})).includes("default:limits"));
  await until(() => true);
  const draft = host.querySelector("textarea")!;
  draft.focus();
  return { draft };
}

const popup = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Limits"]');
/** Presses a key where the focus is; false when the app took it. */
async function press(key: string, init: object = {}) {
  let typed = true;
  await act(async () => {
    typed = document.activeElement!.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }) as unknown as Event);
  });
  return typed;
}
// What Option+L sends on a Mac.
const altL = () => press("¬", { code: "KeyL", altKey: true });

test("Alt+L in the chat box opens Limits without typing, and closes it back to the draft", async (t) => {
  const { draft } = await chat(t, () => Response.json({ fetched_at: 100, providers: [account(42.5)] }));
  assert.equal(await altL(), false, "the key types nothing");
  await until(() => /\$42\.50/.test(popup()?.textContent ?? ""));
  assert.ok(document.activeElement !== draft);
  assert.equal(await altL(), false);
  assert.ok(!popup());
  assert.ok(document.activeElement === draft);
  assert.equal(draft.value, "half a thought");
});

test("Esc, the close button and going to another page close it", async (t) => {
  const { draft } = await chat(t, () => Response.json({ fetched_at: 100, providers: [account(42.5)] }));
  await altL();
  await until(() => !!popup());
  await press("Escape", { code: "Escape" });
  assert.ok(!popup());
  assert.ok(document.activeElement === draft);
  await altL();
  await act(async () => popup()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
  assert.ok(!popup());
  await altL();
  await act(async () => document.querySelector<HTMLButtonElement>("[data-go]")!.click());
  await until(() => !popup());
});

test("it opens with the last known balance while the new one loads", async (t) => {
  let answer!: (response: Response) => void;
  let reads = 0;
  await chat(t, () => reads++ === 0
    ? Response.json({ fetched_at: 100, providers: [account(42.5)] })
    : new Promise<Response>((resolve) => { answer = resolve; }));
  await altL();
  await until(() => /\$42\.50/.test(popup()?.textContent ?? ""));
  await altL();
  await altL();
  assert.match(popup()!.textContent!, /\$42\.50/);
  await until(() => reads === 2);
  await act(async () => answer(Response.json({ fetched_at: 200, providers: [account(40)] })));
  await until(() => /\$40\.00/.test(popup()!.textContent!));
});
