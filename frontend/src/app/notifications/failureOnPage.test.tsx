/** TASK-4358: a failure a Settings page shows raises no pop-up as well; one nothing shows still does. */
import assert from "node:assert/strict";
import test, { afterEach, beforeEach, mock } from "node:test";
import React, { act, useState, type ComponentType, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { integrationsApi } from "@/app/integrations/api";
import { requestJson } from "@/lib/apiClient";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { ConfirmHost } from "@/lib/ui/confirmAction";
import { SaveBarScope } from "@/lib/ui/SaveBar";
import { fetchNotifierSettled, installGlobalFetchNotifier } from "./installGlobalFetchNotifier";

const window = new Window({ url: "http://localhost/settings" });
for (const [key, value] of Object.entries({
  window, document: window.document, navigator: window.navigator, localStorage: window.localStorage,
  HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement, Element: window.Element, Node: window.Node,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, value });

// The preview strip's "streaming" dot needs the whole chat stream; nothing here streams.
mock.module("@/app/_components/FileTypeIcon", { defaultExport: () => null });
mock.module("@/app/chat/stream/useStreamingBotIds", { namedExports: { useStreamingBotIds: () => new Set() } });

let reply: (url: string) => Response = () => Response.json({});
const refused = (reason: string | null = "Sample refusal") => reason
  ? Response.json({ detail: reason }, { status: 500 }) : new Response("<html></html>", { status: 500 });
Object.defineProperty(window, "fetch", { configurable: true, writable: true, value: async (input: RequestInfo | URL) =>
  String(input) === "/api/chat/auth" ? Response.json({ entity_id: "sample" }) : reply(String(input)) });
installGlobalFetchNotifier();
globalThis.fetch = window.fetch as unknown as typeof fetch;

const popups = () => useNotificationStore.getState().notifications.map((n) => n.message);
const settled = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await fetchNotifierSettled();
});
let unmount: () => Promise<void> = async () => {};
beforeEach(() => { useNotificationStore.getState().clear(); });
afterEach(async () => { await unmount(); });

async function mount(node: ReactNode, retry: number | false = false) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry, retryDelay: 100, gcTime: 0 } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
    <div className="tools-surface"><SaveBarScope>{node}</SaveBarScope></div><ConfirmHost />
  </MemoryRouter></QueryClientProvider>));
  unmount = async () => { await act(async () => root.unmount()); await client.cancelQueries(); client.clear(); host.remove(); unmount = async () => {}; };
  return host;
}
const press = (name: string) => act(async () => {
  const found = [...document.querySelectorAll("button")].find((b) => b.textContent === name);
  assert.ok(found, `Missing ${name} button`);
  found.click();
});

/** A button that saves to `url`, showing a refusal the way `show` says. */
function Save({ name, url, show }: { name: string; url: string; show?: (reason: string) => ReactNode }) {
  const [error, setError] = useState("");
  return <><button type="button" onClick={() => void requestJson(url, { method: "POST" }, "Save failed")
    .catch((err: Error) => setError(err.message))}>{name}</button>{error && show?.(error)}</>;
}
const inline = (reason: string) => <p>Couldn&apos;t save: {reason}</p>;

for (const [name, load] of [
  ["Bot secrets", () => import("@/app/(app)/(dashboard)/tools/settings/secrets/page")],
  ["Context", () => import("@/app/(app)/(dashboard)/tools/settings/context/page")],
  ["Voices", () => import("@/app/(app)/(dashboard)/tools/tts/page")],
  ["Mixer", () => import("@/app/(app)/(dashboard)/tools/tts/VoiceMixerPage")],
] as [string, () => Promise<{ default: ComponentType }>][]) test(`${name}: a failed load shows on the page and raises no pop-up`, async () => {
  const { default: Page } = await load();
  reply = () => refused();
  const host = await mount(<Page />, 2);
  await settled();
  assert.match(host.textContent ?? "", /Sample refusal/);
  assert.deepEqual(popups(), []);
});

/** TASK-4444: Tasks, Releases, Queue, Playground and Files say a failed list in their own words. */
for (const [name, load, list, words] of [
  ["All Tasks", () => import("@/app/(app)/(dashboard)/tasks/_components/AllTasksGrid"), "/api/tasks/grid", /Couldn’t load tasks/],
  ["Releases", () => import("@/app/(app)/(dashboard)/tasks/releases/page"), "/api/tasks/releases", /Releases are temporarily unavailable/],
  ["Queue", () => import("@/app/(app)/(dashboard)/tasks/queue/page"), "/inter-bot-deliveries/queues", /Couldn't load the queue/],
  ["Playground", () => import("@/app/(app)/(dashboard)/playground/page"), "/api/playground", /Playground is unavailable right now/],
  ["Files", async () => {
    const { default: Tree } = await import("@/app/diffs/FileTree");
    return { default: () => <Tree pageScroll selected={null} onSelect={() => {}} /> };
  }, "/api/repos/files/tree", /Directory is unreadable/],
] as [string, () => Promise<{ default: ComponentType }>, string, RegExp][]) test(`${name}: a failed list says so on the page, in its own words, with no pop-up`, async () => {
  const { default: Page } = await load();
  reply = (url) => url.includes(list) ? refused() : Response.json({});
  const host = await mount(<Page />);
  await settled();
  assert.match(host.textContent ?? "", words);
  assert.deepEqual(popups(), []);
});

test("Queue says it failed while it is still trying again, since live events keep restarting the tries", async () => {
  const { default: Page } = await import("@/app/(app)/(dashboard)/tasks/queue/page");
  reply = () => refused();
  const host = await mount(<Page />, 1000);
  // Not settled(): that waits for every retry, so the page would no longer be trying.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  assert.match(host.textContent ?? "", /Couldn't load the queue/);
  assert.doesNotMatch(host.textContent ?? "", /Loading the queue/);
  // Closing the page stops the retries; then let their checks finish, or they pop up in the next test.
  await unmount();
  await settled();
});

test("a page that words the failure itself raises no pop-up, and one that then shows nothing does", async () => {
  const Card = ({ quiet }: { quiet?: boolean }) => {
    const [error, setError] = useState("");
    return <><button type="button" onClick={() => void integrationsApi.configureCredentials("sample", {})
      .catch((err: Error) => setError(err.message))}>Save</button>{!quiet && error && <p>{error}</p>}</>;
  };
  // A code the page has its own sentence for, and a reason it doesn't know.
  for (const [reason, words] of [["storage_unavailable", /settings database is unavailable/], ["Sample refusal", /didn't get an answer/]] as const) {
    reply = () => refused(reason);
    const host = await mount(<Card />);
    await press("Save"); await settled();
    assert.match(host.textContent ?? "", words);
    assert.deepEqual(popups(), []);
    await unmount();
    await mount(<Card quiet />);
    await press("Save"); await settled();
    assert.deepEqual(popups(), [reason]);
    useNotificationStore.getState().clear();
    await unmount();
  }
});

test("a failed save shown next to its button raises no pop-up, with or without a reason, also when tried again", async () => {
  for (const reason of ["Disk full", null]) {
    reply = () => refused(reason);
    const host = await mount(<Save name="Save" url="/api/a" show={inline} />);
    for (let i = 0; i < 2; i++) { await press("Save"); await settled(); }
    assert.match(host.textContent ?? "", reason ? /Disk full/ : /Save failed \(500\)/);
    assert.deepEqual(popups(), []);
    await unmount();
  }
});

test("a failure nothing on screen reports raises the pop-up", async () => {
  reply = () => refused("Disk full");
  await mount(<Save name="Save" url="/api/silent" />);
  await press("Save");
  await settled();
  assert.deepEqual(popups(), ["Disk full"]);
});

test("another request's older message with the same reason doesn't hide a silent failure", async () => {
  reply = () => refused("Disk full");
  await mount(<><Save name="Shown" url="/api/b" show={inline} /><Save name="Silent" url="/api/c" /></>);
  await press("Shown");
  await settled();
  assert.deepEqual(popups(), []);
  await press("Silent");
  await settled();
  assert.deepEqual(popups(), ["Disk full"]);
});

test("a message in the chat beside the page, or outside any page or window, doesn't count", async () => {
  reply = () => refused("Disk full");
  for (const [i, wrap] of [
    (reason: string) => <div data-workspace-pane="chat">{reason}</div>,
    (reason: string) => { document.querySelector("#elsewhere")!.textContent = reason; return null; },
  ].entries()) {
    useNotificationStore.getState().clear();
    const elsewhere = document.createElement("div");
    elsewhere.id = "elsewhere";
    document.body.append(elsewhere);
    await mount(<Save name="Save" url={`/api/place-${i}`} show={wrap} />);
    await press("Save");
    await settled();
    assert.deepEqual(popups(), ["Disk full"]);
    await unmount();
    elsewhere.remove();
  }
});

test("chat and approvals requests keep their pop-up beside a Settings page", async () => {
  reply = () => refused("Disk full");
  await mount(<Save name="Save" url="/api/chat/approvals/sample/resolve" show={inline} />);
  await press("Save");
  await settled();
  assert.deepEqual(popups(), ["Disk full"]);
});

test("what the chat beside a Settings page asks for pops up at once, not after the wait", async () => {
  reply = () => refused("Disk full");
  await mount(null);
  const { fetchTurnLog } = await import("@/app/chat/turnLogs");
  for (const ask of [
    () => fetchTurnLog("sample"),
    ...["/api/chat/history?botId=sample", "/api/chat/tool-calls?ids=1", "/api/chat/proxy/v1/chat/completions", "/api/media/response-audio"]
      .map((url) => () => fetch(url)),
  ]) {
    useNotificationStore.getState().clear();
    await act(async () => { await Promise.resolve(ask()).catch(() => {}); await new Promise((resolve) => setTimeout(resolve, 50)); });
    assert.deepEqual(popups(), ["Disk full"], String(ask));
  }
});

test("a read that goes through on a second try leaves no pop-up behind", async () => {
  await mount(null);
  reply = () => refused("Disk full");
  await fetch("/api/read");
  reply = () => Response.json({});
  await fetch("/api/read");
  await settled();
  assert.deepEqual(popups(), []);
});
