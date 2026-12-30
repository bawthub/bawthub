/** TASK-4695: the key form says what saving does, saves it there, and tells the bot how it went. */
import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { useAppStore } from "@/lib/useAppStore";
import type { ToolActivityCall } from "./activity/agentActivity";
import { ChatPaneBotContext } from "./chatPaneBot";
import SecretRequestCard from "./SecretRequestCard";
import { ChatStreamActionsContext, type ChatStreamActions } from "./stream/chatStreamActions";

const KEY = "made-up-key-1111";
const SINCE = "2026-01-01T00:00:00Z";

type Row = { id: string; name: string; last4: string | null; since: string | null };
let rows: Row[] = [];
let admin = true;
let refusal: string | null = null;
let sent: string[] = [];
let posted: { url: string; body: unknown }[] = [];

const described = ({ id, name, last4, since }: Row) => ({
  id, label: "Sample API", auth_methods: ["api_key"],
  connection: { connected: !!since, connected_at: since, status: since ? "connected" : "disconnected" },
  key: { id, provider: "sample-api", number: 1, name, last4 },
});

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
// The queries outlive their card by minutes, which would keep the test open.
let unmount = async () => {};
afterEach(async () => { await unmount(); client.clear(); });

beforeEach(() => {
  rows = [{ id: "sample-api", name: "Account 1", last4: null, since: null }];
  admin = true; refusal = null; sent = []; posted = [];
  useAppStore.setState({ selectedUser: "alice" });
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/admin-access")) return Response.json({ isAdmin: admin });
    if (init?.method === "POST" && url.includes("/v1/providers/")) {
      posted.push({ url, body: JSON.parse(String(init.body)) });
      if (refusal) return Response.json({ detail: refusal }, { status: 400 });
      rows = [{ id: "sample-api", name: "Account 1", last4: "1111", since: "2026-02-02T00:00:00Z" }];
      return Response.json({ provider_id: "sample-api", key: { last4: "1111" } });
    }
    if (url.endsWith("/v1/providers")) return Response.json({ providers: rows.map(described) });
    return Response.json({});
  }) as typeof fetch;
});

const actions = {
  startStream: async (input: { userMessage: { content: string } }) => { sent.push(input.userMessage.content); },
} as unknown as ChatStreamActions;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

async function mount(result: object = {}) {
  const call = {
    name: "mcp__bawthub__secret_request", status: "completed", arguments: { name: "any", purpose: "For the sample" },
    result: JSON.stringify({ status: "requested", name: "any", provider_id: "sample-api", provider: "Sample API", key_name: "Account 1", ...result }),
  } as unknown as ToolActivityCall;
  const mounted = await mountTest(
    <QueryClientProvider client={client}><MemoryRouter>
      <ChatPaneBotContext.Provider value="sample-bot"><ChatStreamActionsContext.Provider value={actions}>
        <SecretRequestCard call={call} />
      </ChatStreamActionsContext.Provider></ChatPaneBotContext.Provider>
    </MemoryRouter></QueryClientProvider>);
  const { host } = mounted;
  unmount = mounted.unmount;
  await settle();
  return {
    host,
    text: () => host.textContent ?? "",
    paste: async () => {
      const input = host.querySelector("input")!;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
      await act(async () => { set.call(input, KEY); input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event); });
      await act(async () => { host.querySelector("form")!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
      await settle();
    },
  };
}

test("saving adds the key under the provider and tells the bot", async () => {
  const card = await mount();
  assert.match(card.text(), /Adds this as Account 1 under Sample API\./);
  await card.paste();
  assert.deepEqual(posted, [{ url: "/api/chat/proxy/v1/providers/sample-api/keys?bot_id=sample-bot", body: { name: "Account 1", api_key: KEY } }]);
  assert.match(card.text(), /Connected · ends in 1111/);
  assert.ok(card.host.querySelector("input") === null);
  assert.deepEqual(sent, ["The Sample API key `Account 1` is connected. It ends in 1111."]);
});

test("replacing says which key goes, and saves over exactly that one", async () => {
  rows = [{ id: "sample-api", name: "Account 1", last4: "2222", since: SINCE }];
  const card = await mount({ replaces_last4: "2222", replaces_since: SINCE });
  assert.match(card.text(), /Replaces Account 1 under Sample API, the key that ends in 2222\./);
  await card.paste();
  assert.equal(posted[0].url, "/api/chat/proxy/v1/providers/sample-api/connect/api-key?bot_id=sample-bot");
  assert.match(card.text(), /Connected/);
});

test("a key that changed since the bot asked is not offered for replacing", async () => {
  rows = [{ id: "sample-api", name: "Account 1", last4: "3333", since: "2026-03-03T00:00:00Z" }];
  const card = await mount({ replaces_last4: "2222", replaces_since: SINCE });
  assert.match(card.text(), /Connected · ends in 3333/);
  assert.ok(card.host.querySelector("form") === null);
});

test("the provider's own error stays on the open form and reaches the bot, never the key", async () => {
  refusal = "The provider refused this key.";
  const card = await mount();
  await card.paste();
  assert.match(card.host.querySelector("[role=alert]")!.textContent!, /The provider refused this key\./);
  assert.ok(card.host.querySelector("form"));
  assert.deepEqual(sent, ["The Sample API key `Account 1` is not connected: `The provider refused this key.`"]);
  assert.ok(!sent.join().includes(KEY));
});

test("someone who isn't an admin gets a plain message, not a form", async () => {
  admin = false;
  const card = await mount();
  assert.match(card.text(), /Only an admin can add or replace API keys here\. Ask one to do it\./);
  assert.ok(card.host.querySelector("form") === null);
});

test("someone who isn't an admin sees a finished request as just Connected", async () => {
  admin = false;
  rows = [{ id: "sample-api", name: "Account 1", last4: "3333", since: "2026-03-03T00:00:00Z" }];
  const card = await mount({ replaces_last4: "2222", replaces_since: SINCE });
  assert.match(card.text(), /Connected$/);
  assert.doesNotMatch(card.text(), /3333|Settings|Only an admin/);
  assert.ok(card.host.querySelector("a, button, form") === null);
});

test("an old key still waiting to be replaced isn't shown as done to someone who isn't an admin", async () => {
  admin = false;
  rows = [{ id: "sample-api", name: "Account 1", last4: "2222", since: SINCE }];
  const card = await mount({ replaces_last4: "2222", replaces_since: SINCE });
  assert.match(card.text(), /Only an admin can add or replace API keys here/);
  assert.doesNotMatch(card.text(), /Connected/);
});
