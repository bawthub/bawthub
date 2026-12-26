import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { useAppStore } from "@/lib/useAppStore";
import { isBackgroundRequest } from "../../lib/backgroundRequest";
import { notify } from "@/lib/notifications/notify";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";

const store = () => useNotificationStore.getState();
const originalFetch = globalThis.fetch;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
let requests: { url: RequestInfo | URL; init?: RequestInit }[];
let refreshes: number;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  store().clear();
  useAppStore.setState({ selectedUser: "user-a", selectedBot: "bot-a" });
  requests = [];
  refreshes = 0;
  const target = new EventTarget();
  target.addEventListener("notifications:refresh", () => { refreshes++; });
  Object.defineProperty(globalThis, "window", { configurable: true, value: target });
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return new Response('{"ok":true}');
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
  useAppStore.setState({ selectedUser: "", selectedBot: "" });
  store().clear();
  mock.restoreAll();
});

test("ordinary toasts never POST, including a non-persist coalesced occurrence", async () => {
  notify.success("Transient");
  notify.info("Explicit transient", { persist: false });
  const id = notify.info("Saved", { persist: true, dedupeKey: "save" });
  await settle();
  assert.equal(requests.length, 1);
  notify.info("Still transient", { dedupeKey: "save" });
  assert.equal(store().notifications.at(-1)?.id, id);
  await settle();
  assert.equal(requests.length, 1, "a previous persist flag is not a new opt-in");
});

test("persist:true records title, body, source, tone and selected user/bot, then refreshes bell", async () => {
  const id = notify.warning("Keep this detail", {
    title: "Durable warning", source: "settings", persist: true,
  });
  assert.equal(store().notifications[0].id, id);
  assert.equal(store().history[0].message, "Keep this detail");
  await settle();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/notifications");
  assert.equal(requests[0].init?.method, "POST");
  assert.equal(requests[0].init?.credentials, "same-origin");
  assert.ok(isBackgroundRequest(requests[0].url, requests[0].init));
  assert.deepEqual(JSON.parse(requests[0].init?.body as string), {
    entityId: "user-a", botId: "bot-a", turnId: `toast-${id}`,
    title: "Durable warning", body: "Keep this detail", severity: "WARNING",
    metadata: { type: "toast", source: "settings", tone: "warning", count: 1, lastAt: store().history[0].createdAt },
  });
  assert.equal(refreshes, 1);
});

test("explicit user/bot override selected context and errors map to critical", async () => {
  notify.error("Needs attention", { persist: true, entityId: "user-b", botId: "bot-b" });
  await settle();
  const body = JSON.parse(requests[0].init?.body as string);
  assert.equal(body.entityId, "user-b");
  assert.equal(body.botId, "bot-b");
  assert.equal(body.title, "Needs attention");
  assert.equal(body.severity, "CRITICAL");
  assert.deepEqual({ ...body.metadata, lastAt: undefined }, { type: "toast", source: "notification", tone: "error", count: 1, lastAt: undefined });
});

test("missing user or bot skips persistence but retains the toast", async () => {
  for (const scope of [
    { selectedUser: "", selectedBot: "bot-a" },
    { selectedUser: "user-a", selectedBot: "" },
    { selectedUser: "  ", selectedBot: "bot-a" },
  ]) {
    useAppStore.setState(scope);
    notify.info("Still visible", { persist: true });
  }
  await settle();
  assert.equal(requests.length, 0);
  assert.equal(store().notifications.length, 3);
  assert.equal(store().history.length, 3);
});

test("SSR does not POST and still records local history", async () => {
  Reflect.deleteProperty(globalThis, "window");
  notify.info("Server render", { persist: true });
  await settle();
  assert.equal(requests.length, 0);
  assert.equal(store().history[0].message, "Server render");
});

test("pending network work does not block, and later context changes cannot retarget it", async () => {
  let finish!: (response: Response) => void;
  globalThis.fetch = (url, init) => {
    requests.push({ url, init });
    return new Promise<Response>((resolve) => { finish = resolve; });
  };
  const id = notify.success("Immediately visible", { persist: true });
  assert.equal(typeof id, "string");
  assert.equal(store().notifications[0].id, id);
  assert.equal(refreshes, 0);
  useAppStore.setState({ selectedUser: "user-b", selectedBot: "bot-b" });
  finish(new Response('{"ok":true}'));
  await settle();
  assert.equal(JSON.parse(requests[0].init?.body as string).entityId, "user-a");
  assert.equal(JSON.parse(requests[0].init?.body as string).botId, "bot-a");
  assert.equal(refreshes, 1);
});

test("repeated persisted notices use a stable bell key and map success/info to INFO", async () => {
  const first = notify.success("Saved", { persist: true, dedupeKey: "save" });
  const second = notify.info("Saved again", { persist: true, dedupeKey: "save" });
  await settle();
  assert.equal(first, second);
  assert.equal(requests.length, 2);
  const bodies = requests.map((request) => JSON.parse(request.init?.body as string));
  // TASK-3708: the dedupeKey owns the bell row, so it is stable across reloads too.
  assert.deepEqual(bodies.map((body) => body.turnId), ["toast-save", "toast-save"]);
  assert.deepEqual(bodies.map((body) => [body.metadata.dedupeKey, body.metadata.count]), [["save", 1], ["save", 2]]);
  assert.deepEqual(bodies.map((body) => body.severity), ["INFO", "INFO"]);
  assert.equal(store().notifications[0].count, 2);
});

test("network, HTTP and synchronous fetch failures preserve the original toast without recursion", async () => {
  const warn = mock.method(console, "warn", () => {});
  for (const failure of [
    () => Promise.reject(new Error("Offline")),
    () => Promise.resolve(new Response("Failed", { status: 500 })),
    () => { throw new Error("Synchronous failure"); },
  ]) {
    globalThis.fetch = failure;
    notify.error("Original failure", { persist: true });
    await settle();
  }
  assert.equal(store().notifications.length, 3);
  assert.equal(store().history.length, 3);
  assert.equal(refreshes, 0);
  assert.equal(warn.mock.callCount(), 3);
});
