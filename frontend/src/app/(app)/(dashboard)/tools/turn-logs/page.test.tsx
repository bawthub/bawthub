import assert from "node:assert/strict";
import test, { before, mock, type TestContext } from "node:test";
import { act } from "react";
import { Window } from "happy-dom";
import { createMemoryRouter, RouterProvider } from "react-router-dom";

const window = new Window({ url: "http://localhost/ops/turn-logs" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
window.HTMLElement.prototype.scrollIntoView = () => {};

const context = "[Context for this turn, not from the user]\n## House rules\nBe brief.";
const base = { created_at: "2026-12-24T16:00:00Z", model: "model-a", bot_id: "gardener" };
const details: { id: string; tool_calls?: unknown[]; [field: string]: unknown }[] = [
  { ...base, id: "t-ok", status: "ok", user_prompt: "Is it cold?", response: "Yes, **29°F**.",
    request: { messages: [{ role: "system", content: "Rules" }, { role: "user", content: context }, { role: "user", content: "Is it cold?" }] },
    tool_calls: [{ name: "weather", arguments: { city: "here" }, result: "29°F overnight" }] },
  { ...base, id: "t-failed", status: "error", user_prompt: "Again?", response: "Half an ans", error_text: "The provider timed out.",
    request: { messages: [{ role: "user", content: "Again?" }] } },
  { ...base, id: "t-running", status: "streaming", user_prompt: "And now?", response: "" },
];
mock.module("@/app/tools/useToolsContext", { namedExports: { useToolsContext: () => ({ selectedBot: "gardener" }) } });
mock.module("@/app/useSetSelectedBot", { namedExports: { useSetSelectedBot: () => () => {} } });
mock.module("@/app/tools/api", { namedExports: { toolsApi: {
  getTurnLogs: async () => ({ turns: details.map((turn) => ({ ...turn, tool_call_count: turn.tool_calls?.length ?? 0 })) }),
  getTurnLogDetail: async (id: string) => details.find((turn) => turn.id === id),
} } });
let isAdmin = true;
mock.module("@/lib/useIsAdmin", { namedExports: { useIsAdmin: () => isAdmin } });
mock.module("@/lib/MarkdownRenderer", { namedExports: { RichMarkdown: ({ content }: { content: string }) => <div>{content}</div> } });
for (const path of ["./ContextTrendPanel", "./TurnRawViewer"]) mock.module(path, { defaultExport: () => null });

let Page: typeof import("./page").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ default: Page } = await import("./page"));
  ({ createRoot } = await import("react-dom/client"));
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });

async function mount(t: TestContext, { width, search = "" }: { width: number; search?: string }) {
  t.mock.method(window.HTMLElement.prototype, "getBoundingClientRect", () => ({ width, height: 0, top: 0, left: 0 }) as never);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const router = createMemoryRouter([{ path: "/ops/turn-logs", element: <Page /> }], { initialEntries: [`/ops/turn-logs${search}`] });
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  const list = () => host.querySelector("[data-testid=turn-list-scroll]");
  const reader = () => host.querySelector("[data-testid=turn-reader]");
  const press = async (name: string) => {
    const button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent?.includes(name));
    assert.ok(button, `button ${name}`);
    await act(async () => button.click());
    await settle();
  };
  return { list, reader, press };
}

test("beside the list, a turn opens as prompt, context and response, then its raw detail", async (t) => {
  const { list, reader } = await mount(t, { width: 1200, search: "?turn_id=t-ok" });
  assert.equal(list()!.querySelectorAll("button[aria-current]").length, 3);
  const headings = Array.from(reader()!.querySelectorAll("h2, h3"), (item) => item.textContent);
  assert.deepEqual(headings, ["User prompt", "Context for this turn", "Response", "Raw detail",
    "Request messages (3)", "Tool calls (1)", "Sent to provider (0)"]);
  const text = reader()!.textContent!;
  assert.match(text, /House rulesBe brief\./);
  assert.match(text, /OK.*1 tool/);
  assert.doesNotMatch(text, /Turns/);
});

test("in a narrow pane the list comes first, a tap opens the turn, and Turns returns to its card", async (t) => {
  const { list, reader, press } = await mount(t, { width: 390 });
  assert.ok(list() && !reader());
  await press("Again?");
  assert.ok(!list() && reader());
  await press("Turns");
  assert.ok(list() && !reader());
  assert.match(document.activeElement!.textContent!, /Again\?/);
});

test("a linked turn opens straight away in a narrow pane", async (t) => {
  const { list, reader } = await mount(t, { width: 390, search: "?turn_id=t-ok" });
  assert.ok(!list() && reader());
});

test("failed and running turns say so instead of showing an ordinary reply", async (t) => {
  const { reader, press } = await mount(t, { width: 1200 });
  await press("Again?");
  assert.match(reader()!.textContent!, /Failed.*No context note for this turn\..*The provider timed out\..*Saved before it failed.*Half an ans/);
  await press("And now?");
  assert.match(reader()!.textContent!, /Running.*The request wasn't saved.*Still running\. No reply yet\./);
  const wipe = Array.from(reader()!.querySelectorAll("button")).find((item) => item.textContent === "Wipe")!;
  assert.equal(wipe.disabled, true);
});

test("someone who isn't an admin reads a turn without Wipe", async (t) => {
  t.after(() => { isAdmin = true; });
  const buttons = (reader: Element) => Array.from(reader.querySelectorAll("button"), (item) => item.textContent);
  assert.ok(buttons((await mount(t, { width: 1200, search: "?turn_id=t-ok" })).reader()!).includes("Wipe"));
  isAdmin = false;
  const { reader } = await mount(t, { width: 1200, search: "?turn_id=t-ok" });
  assert.ok(!buttons(reader()!).includes("Wipe"));
  assert.match(reader()!.textContent!, /Is it cold\?/);
});
