// TASK-4335: what the conversation list does when the server refuses.
import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { isFailureShownByCaller } from "@/lib/backgroundRequest";
import ThreadSwitcher from "./ThreadSwitcher";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { useThreadStore } from "./threads/useThreadStore";

Object.assign(globalThis, {
  requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
});

const ROW = { id: "00000000-0000-4000-8000-000000000001", bot_id: "scout", status: "archived", started_at: "2026-01-01T00:00:00Z",
  ended_at: null, archived_at: null, session_metadata: { title: "Trip plans", title_source: "user" } };
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const text = () => document.body.textContent ?? "";
const button = (name: RegExp) => [...document.querySelectorAll("button")]
  .find((b) => name.test(b.getAttribute("aria-label") ?? b.textContent ?? ""));
const press = async (name: RegExp) => { const b = button(name); assert.ok(b, `no button ${name}`); await act(async () => b.click()); await settle(); };
beforeEach(() => useThreadStore.setState({ threadsByBot: {}, loadedBots: {}, loadingBots: {}, failedBots: {} }));

async function open(t: TestContext, list: boolean) {
  const server = { list, saves: false, marks: [] as string[], hold: Promise.resolve() };
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const saving = init?.method === "PATCH" || init?.method === "DELETE";
    if (saving) server.marks.push(`${init.method} ${isFailureShownByCaller(input, init)}`);
    if (saving) await server.hold;
    if (saving ? !server.saves : String(input).includes("/sessions") && !server.list) return new Response(null, { status: 500 });
    return Response.json(saving ? ROW : { sessions: [ROW], data: [], bots: [] });
  });
  const client = new QueryClient();
  t.after(() => client.clear());
  await mountTest(<QueryClientProvider client={client}><MemoryRouter>
    <ThreadSwitcher open onClose={() => {}} selectedBot="scout" selectedUser="sample-user" onNewThread={() => {}} />
  </MemoryRouter></QueryClientProvider>);
  await settle();
  return server;
}

test("the bot picker opens outside the window, which would cut it off, and Escape closes only the picker (TASK-5014)", async (t) => {
  await open(t, true);
  const picker = () => document.getElementById("conversation-bot-picker");
  await press(/^Browse conversations by bot/);
  assert.ok(picker());
  assert.ok(picker()!.closest('[role="dialog"]') === null);
  await act(async () => { document.body.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event); });
  assert.ok(picker() === null);
  assert.match(text(), /Trip plans/);
});

test("a refused rename keeps the typed name; saving it again clears the message", async (t) => {
  const server = await open(t, true);
  await press(/^Rename/);
  const box = () => document.querySelector<HTMLInputElement>('input[id^="thread-title-"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(box(), "Lisbon in May");
    box()!.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  await press(/^Save name/);
  assert.equal(box()?.value, "Lisbon in May");
  assert.match(text(), /Rename failed/);
  server.saves = true;
  await press(/^Save name/);
  assert.ok(box() === null);
  assert.match(text(), /Lisbon in May/);
  assert.doesNotMatch(text(), /Rename failed/);
  assert.deepEqual(server.marks, ["PATCH true", "PATCH true"]);
});

test("a refused remove says so in the list only, and Cancel takes the message away", async (t) => {
  const server = await open(t, true);
  await press(/^(Remove|Delete)/);
  await press(/^Remove$/);
  assert.match(text(), /Remove failed/);
  assert.deepEqual(server.marks, ["DELETE true"]);
  await press(/^Cancel$/);
  assert.doesNotMatch(text(), /Remove failed/);
});

test("a list that didn't load can be tried again, and a failed refresh keeps the old one", async (t) => {
  const server = await open(t, false);
  assert.match(text(), /Conversations couldn't be loaded/);
  assert.doesNotMatch(text(), /No conversations yet/);
  server.list = true;
  await press(/^Retry/);
  assert.match(text(), /Trip plans/);
  assert.doesNotMatch(text(), /couldn't be/);
  server.list = false;
  await act(async () => useThreadStore.getState().hydrateThreads("scout", "sample-user", { force: true }));
  assert.match(text(), /couldn't be refreshed/);
  assert.match(text(), /Trip plans/);
});

test("a change on its way can't be edited or sent twice, and Cancel still works", async (t) => {
  const server = await open(t, true);
  server.saves = true;
  const box = () => document.querySelector<HTMLInputElement>('input[id^="thread-title-"]');
  let answer = () => {};
  const hold = () => { server.hold = new Promise<void>((resolve) => { answer = resolve; }); };
  hold();
  await press(/^Rename/);
  await press(/^Save name/);
  assert.equal(box()!.readOnly, true);
  assert.equal((button(/^Saving name/) as HTMLButtonElement).disabled, true);
  await act(async () => { box()!.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event); });
  assert.deepEqual(server.marks, ["PATCH true"]);
  await press(/^Cancel/);
  await press(/^Rename/);
  assert.equal(box()!.readOnly, false);
  await act(async () => answer());
  await settle();
  assert.ok(box(), "the first save's answer leaves the reopened box alone");
  await press(/^Cancel/);

  hold();
  await press(/^Remove Trip/);
  await press(/^Remove$/);
  assert.equal((button(/^Removing/) as HTMLButtonElement).disabled, true);
  await act(async () => answer());
  await settle();
  assert.deepEqual(server.marks, ["PATCH true", "DELETE true"]);
  assert.doesNotMatch(text(), /Trip plans/);
});

test("a refusal that comes after its step was left is a notice, never an error on the next step", async (t) => {
  const server = await open(t, true);
  for (const [start, send, refused] of [[/^Rename/, /^Save name/, "Rename failed"], [/^Remove Trip/, /^Remove$/, "Remove failed"]] as const) {
    useNotificationStore.getState().clear();
    let answer = () => {};
    server.hold = new Promise<void>((resolve) => { answer = resolve; });
    await press(start);
    await press(send);
    await press(/^Cancel/);
    await press(/^Rename/);
    await act(async () => answer());
    await settle();
    assert.ok(document.querySelector('input[id^="thread-title-"]'), "the next step stays open");
    assert.doesNotMatch(text(), /failed — try again/);
    assert.deepEqual(useNotificationStore.getState().notifications.map((n) => n.title), [refused]);
    await press(/^Cancel/);
  }
});
