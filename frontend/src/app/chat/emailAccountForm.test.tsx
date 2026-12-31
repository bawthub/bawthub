/** TASK-4795: the email form shows where the password goes, connects the mailbox, and tells the bot how it went. */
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

const PASSWORD = "made-up-password";
const SINCE = "2026-01-01T00:00:00Z";

let mailbox: { address: string; since: string } | null = null;
let admin = true;
let refused = false;
/** Holds a save's reply after the server has saved, until it resolves. */
let holdReply: Promise<void> | null = null;
let sent: string[] = [];
let put: { url: string; values: Record<string, string> }[] = [];

const described = () => ({
  id: "email", label: "Email", auth_method: "credentials",
  connection: { connected: !!mailbox, connected_at: mailbox?.since ?? null, account: null, status: "" },
  // The server leaves values out for someone who isn't an admin.
  fields: [{ name: "address", label: "Email address", kind: "text", required: true, placeholder: "", value: admin ? mailbox?.address ?? "" : "" }],
});

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let unmount = async () => {};
afterEach(async () => { await unmount(); client.clear(); });

beforeEach(() => {
  mailbox = null; admin = true; refused = false; holdReply = null; sent = []; put = [];
  useAppStore.setState({ selectedUser: "alice" });
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/admin-access")) return Response.json({ isAdmin: admin });
    if (init?.method === "PUT") {
      const { values } = JSON.parse(String(init.body));
      put.push({ url, values });
      if (refused) return Response.json({ code: "imap_login_failed", error: "The mail server refused the sign-in." }, { status: 400 });
      mailbox = { address: values.address, since: "2026-02-02T00:00:00Z" };
      const reply = described();
      await holdReply;
      return Response.json(reply);
    }
    if (url.endsWith("/v1/integrations")) return Response.json({ integrations: [described()] });
    return Response.json({});
  }) as typeof fetch;
});

const actions = {
  startStream: async (input: { userMessage: { content: string } }) => { sent.push(input.userMessage.content); },
} as unknown as ChatStreamActions;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

async function mount(email: object = {}) {
  const call = {
    name: "mcp__bawthub__secret_request", status: "completed", arguments: { name: "email", purpose: "To read your mail" },
    result: JSON.stringify({ status: "requested", name: "email", email: {
      address: "new@mail.example", imap_url: "imaps://imap.mail.example:993", smtp_url: "smtps://smtp.mail.example:465", username: "", ...email } }),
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
    connect: async () => {
      const input = host.querySelector("input")!;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
      await act(async () => { set.call(input, PASSWORD); input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event); });
      await act(async () => { host.querySelector("form")!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
      await settle();
    },
  };
}

test("it says where the password goes, connects the mailbox and tells the bot, never the password", async () => {
  const card = await mount();
  assert.match(card.text(), /Email new@mail\.example/);
  assert.match(card.text(), /Signs in to imap\.mail\.example:993 and smtp\.mail\.example:465\./);
  await card.connect();
  assert.deepEqual(put, [{ url: "/api/chat/proxy/v1/integrations/email/credentials?check=true", values: {
    address: "new@mail.example", imap_url: "imaps://imap.mail.example:993", smtp_url: "smtps://smtp.mail.example:465",
    username: "", password: PASSWORD, display_name: "" } }]);
  assert.match(card.text(), /Connected/);
  assert.ok(!card.host.querySelector("form"));
  assert.deepEqual(sent, ["The email account `new@mail.example` is connected."]);
});

test("a refused sign-in stays on the open form and reaches the bot", async () => {
  refused = true;
  const card = await mount();
  await card.connect();
  assert.match(card.host.querySelector("[role=alert]")!.textContent!, /The mail server refused the sign-in\./);
  assert.ok(card.host.querySelector("form"));
  assert.deepEqual(sent, ["The email account `new@mail.example` is not connected: `The mail server refused the sign-in.`"]);
});

test("replacing a mailbox names the one that goes", async () => {
  mailbox = { address: "old@mail.example", since: SINCE };
  const card = await mount({ replaces: "old@mail.example", replaces_since: SINCE });
  assert.match(card.text(), /Your bots will use this instead of old@mail\.example\./);
});

test("a new password for the same mailbox keeps its sender name", async () => {
  mailbox = { address: "new@mail.example", since: SINCE };
  const card = await mount({ replaces: "new@mail.example", replaces_since: SINCE });
  assert.match(card.text(), /Replaces the saved password\./);
  await card.connect();
  assert.ok(!("display_name" in put[0].values));
  assert.match(card.text(), /Connected/);
});

test("after a reload, only a card whose own mailbox was connected says Connected", async () => {
  mailbox = { address: "New@mail.example", since: "2026-03-03T00:00:00Z" };
  const replaced = { replaces: "old@mail.example", replaces_since: SINCE };
  const done = await mount(replaced);
  assert.match(done.text(), /Connected/);
  assert.ok(!done.host.querySelector("form"));
  await unmount(); client.clear();
  // Another card's mailbox took its place: this one was never signed in to.
  mailbox = { address: "other@mail.example", since: "2026-03-03T00:00:00Z" };
  const overtaken = await mount(replaced);
  assert.match(overtaken.text(), /Not connected\. Your bots now use other@mail\.example\./);
  assert.ok(!overtaken.host.querySelector("form"));
});

test("a card left open follows the mailbox when another replaces it", async () => {
  const card = await mount();
  await card.connect();
  assert.match(card.text(), /Connected/);
  mailbox = { address: "other@mail.example", since: "2026-03-03T00:00:00Z" };
  await act(async () => { await client.invalidateQueries({ queryKey: ["integrations"] }); });
  await settle();
  assert.match(card.text(), /Not connected\. Your bots now use other@mail\.example\./);
});

test("a slow save reply doesn't undo a mailbox connected after it", async () => {
  let release = () => {};
  holdReply = new Promise((resolve) => { release = resolve; });
  const card = await mount();
  await card.connect();
  const other = { address: "other@mail.example", since: "2026-03-03T00:00:00Z" };
  mailbox = other;
  await act(async () => { await client.invalidateQueries({ queryKey: ["integrations"] }); });
  await settle();
  // Keep the closing re-read out of it: the reply alone must not roll the list back.
  const read = globalThis.fetch;
  let finishRead = () => {};
  const held = new Promise<void>((resolve) => { finishRead = resolve; });
  globalThis.fetch = ((input: string, init?: RequestInit) =>
    String(input).endsWith("/v1/integrations") ? held.then(() => read(input, init)) : read(input, init)) as typeof fetch;
  release();
  await settle();
  assert.match(card.text(), /Not connected\. Your bots now use other@mail\.example\./);
  const [cached] = client.getQueryData<ReturnType<typeof described>[]>(["integrations"])!;
  assert.equal(cached.fields[0].value, other.address);
  assert.deepEqual(sent, ["The email account `new@mail.example` is not connected: `other@mail.example was connected after it`"]);
  finishRead();
  await settle();
});

test("an earlier refusal goes once the mailbox is connected from elsewhere", async () => {
  refused = true;
  const card = await mount();
  await card.connect();
  assert.ok(card.host.querySelector("[role=alert]"));
  mailbox = { address: "new@mail.example", since: "2026-03-03T00:00:00Z" };
  await act(async () => { await client.invalidateQueries({ queryKey: ["integrations"] }); });
  await settle();
  assert.match(card.text(), /Connected/);
  assert.ok(!card.host.querySelector("[role=alert]"));
});

test("a list older than the request doesn't close the form", async () => {
  mailbox = { address: "new@mail.example", since: "2025-12-01T00:00:00Z" };
  const card = await mount({ replaces: "new@mail.example", replaces_since: SINCE });
  assert.ok(card.host.querySelector("form"));
});

test("someone who isn't an admin gets a plain message, and no claim about an address they can't see", async () => {
  admin = false;
  const card = await mount();
  assert.match(card.text(), /Only an admin can connect email here\. Ask one to do it\./);
  assert.ok(!card.host.querySelector("form"));
  await unmount(); client.clear();
  mailbox = { address: "other@mail.example", since: SINCE };
  const done = await mount();
  assert.match(done.text(), /Email was set up after the bot asked for this\.$/);
});
