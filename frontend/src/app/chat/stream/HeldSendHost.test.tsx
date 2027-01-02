import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatStreamProvider } from "./ChatStreamContext";
import HeldSendHost from "./HeldSendHost";
import { VoiceCallProvider } from "../../VoiceCallContext";
import type { onAppResync } from "@/lib/appResync";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { useAppStore } from "@/lib/useAppStore";
import { resetHeldSendsForTest, type HeldSend } from "./appDownHold";

// TASK-4198: a held message goes out with no chat open, through the real send path.

const win = new Window({ url: "http://localhost/tasks" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, localStorage: { configurable: true, value: win.localStorage },
  HTMLElement: { configurable: true, value: win.HTMLElement }, CustomEvent: { configurable: true, value: win.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, writable: true, value: true },
});
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); }); };
const THREAD = "00000000-0000-4000-8000-0000000000bb";
const held = (id: string, bot: string, over: Partial<HeldSend> = {}): HeldSend => ({
  messageId: `00000000-0000-4000-8000-00000000000${id}`, userId: "sample-user", botId: bot, sessionId: null, text: `message ${id}`,
  timestamp: "2026-01-01T00:00:00Z", images: [], attachments: [], heldAt: Number(id), ...over,
});
type Sent = { user_message_id: string; session_id?: string; messages: { content: string; attachment_ids?: string[] }[] };

async function onAnotherPage(t: TestContext, bot: string, agent: boolean, rows: HeldSend[], chat: () => Response) {
  const { createRoot } = await import("react-dom/client");
  const store = new Map(rows.map((row) => [row.messageId, row]));
  let fire = () => {};
  const listen: typeof onAppResync = (handler) => { fire = () => handler({ reason: "reconnect", gapMs: 0 }); return () => {}; };
  resetHeldSendsForTest({ listen, store: {
    load: async () => [...store.values()], get: async (id) => store.get(id),
    put: async (row) => { store.set(row.messageId, row); }, remove: async (id) => { store.delete(id); },
  } });
  const sent: Sent[] = [];
  const uploads: unknown[] = [];
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    if (path === "/api/chat/uploads") uploads.push(init?.body);
    if (path === "/api/chat/uploads") return Response.json({ asset_id: "asset-1", kind: "image", sha256: "x", mime_type: "image/png",
      size_bytes: 1, filename: "a.png", urls: { original: "/v1/uploads/asset-1" } });
    if (path === "/api/chat" && init?.method === "POST") { sent.push(JSON.parse(String(init.body)) as Sent); return chat(); }
    return Response.json({ activeBotIds: [], data: [], settings: [], turns: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["config-schema"], { settings: [] });
  client.setQueryData(["bots"], [{ slug: bot, name: "Sample", tags: [], agent_backend: agent ? "claude-code" : null }]);
  useAppStore.setState({ selectedUser: "sample-user" });
  useNotificationStore.setState({ notifications: [] });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
    <VoiceCallProvider><ChatStreamProvider><HeldSendHost /></ChatStreamProvider></VoiceCallProvider>
  </MemoryRouter></QueryClientProvider>));
  await settle();
  return { sent, store, uploads, resync: async () => { await act(async () => fire()); await settle(); },
    notices: () => useNotificationStore.getState().notifications, async dispose() { await act(async () => root.unmount()); client.clear(); } };
}
const reply = () => new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { "Content-Type": "text/event-stream" } });
const down = () => Response.json({ error: "app_unreachable" }, { status: 503 });

for (const agent of [true, false]) {
  test(`held messages go once each, in order, with image and thread (${agent ? "agent" : "plain"} bot)`, async (t) => {
    const bot = `held-host-${agent}`;
    let up = false;
    const rows = [held("1", bot, { sessionId: THREAD, images: [{ dataUrl: `data:image/png;base64,${btoa("a")}`, filename: "a.png" }] }), held("2", bot)];
    const page = await onAnotherPage(t, bot, agent, rows, () => (up ? reply() : down()));
    try {
      assert.equal(page.sent.length, 1, "tried on load; still down");
      assert.equal(page.store.size, 2);
      up = true;
      page.sent.length = 0;
      await page.resync(); await page.resync();
      assert.deepEqual(page.sent.map((s) => [s.user_message_id, s.messages[0].content, s.messages[0].attachment_ids, s.session_id]), [
        [rows[0].messageId, "message 1", ["asset-1"], THREAD], [rows[1].messageId, "message 2", undefined, undefined]]);
      assert.equal(page.store.size, 0);
      assert.equal(page.notices().length, 0);
    } finally { await page.dispose(); }
  });
}

test("a held picture goes up at the size it was picked", async (t) => {
  const original = new File(["full size"], "photo.png", { type: "image/png" });
  const images = [{ dataUrl: `data:image/webp;base64,${btoa("small")}`, filename: "photo.webp", original }];
  const page = await onAnotherPage(t, "held-host-full", true, [held("1", "held-host-full", { images })], reply);
  try {
    assert.equal(page.uploads.length, 1);
    const form = page.uploads[0] as FormData;
    const sentFile = form.get("file") as File, modelCopy = form.get("model_copy") as File;
    assert.deepEqual([sentFile.name, await sentFile.text()], ["photo.png", "full size"]);
    assert.deepEqual([modelCopy.type, await modelCopy.text()], ["image/webp", "small"]);
    assert.deepEqual(page.sent[0].messages[0].attachment_ids, ["asset-1"]);
  } finally { await page.dispose(); }
});

test("a dropped connection is kept to be checked, without a notice", async (t) => {
  const page = await onAnotherPage(t, "held-host-drop", true, [held("1", "held-host-drop")], () => { throw new TypeError("Failed to fetch"); });
  try {
    assert.equal(page.sent.length, 1);
    assert.deepEqual([...page.store.values()].map((row) => [row.inflight, row.needsChat]), [[true, undefined]]);
    assert.equal(page.notices().length, 0);
  } finally { await page.dispose(); }
});

for (const [name, answer] of [
  ["an ended thread", () => new Response('LLM Error: {"detail":"Session deleted"}', { status: 410 })],
  ["a freeze", () => new Response('data: {"object":"service.warning","warnings":["request_failed: system_frozen"]}\n\ndata: [DONE]\n\n')],
] as const) {
  test(`${name} is said once, with a link to that chat, and the message is kept`, async (t) => {
    const bot = `held-host-${name.split(" ").at(-1)}`;
    const page = await onAnotherPage(t, bot, true, [held("1", bot, { sessionId: THREAD })], answer);
    try {
      await page.resync();
      assert.equal(page.sent.length, 1);
      assert.deepEqual(page.notices().map((n) => [n.message, n.action?.href, n.count]),
        [["Your message to Sample wasn't sent. Open the chat to try again.", `/chat/${bot}/${THREAD}`, 1]]);
      assert.deepEqual([...page.store.values()].map((row) => [row.inflight, row.needsChat]), [[undefined, true]]);
    } finally { await page.dispose(); }
  });
}
