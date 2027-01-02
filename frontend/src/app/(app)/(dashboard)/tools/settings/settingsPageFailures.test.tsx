/** TASK-4324: what the Settings pages keep and say when a read fails, and what they ask before dropping typed text. */
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import React, { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { ConfirmHost } from "@/lib/ui/confirmAction";
import { SaveBarScope, useUnsavedChanges } from "@/lib/ui/SaveBar";
import IntegrationConnections from "@/app/integrations/IntegrationConnections";
import KeepNotesPanel from "@/app/integrations/keep/KeepNotesPanel";
import NextcloudTalkPanel from "@/app/integrations/NextcloudTalkPanel";
import OAuthIntegrationPanel from "@/app/integrations/OAuthIntegrationPanel";
import type { IntegrationDescriptor } from "@/app/integrations/api";
import { ApiKeyFlow } from "@/app/providers/ProviderConnections";
import HelperPcsPage from "./helper-pcs/page";
import HostAccessPage from "./host-access/page";
import McpServersPage from "./mcp-servers/page";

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

type Reply = (url: string, method: string) => Response | null;
let reply: Reply = () => null;
const refused = () => Response.json({ error: "Sample refusal" }, { status: 500 });
const settle = (ms = 30) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
let unmount: () => Promise<void> = async () => {};

beforeEach((t) => {
  (t as { mock: { method: typeof test.mock.method } }).mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
    reply(String(input), init?.method ?? "GET") ?? Response.json({}));
});
afterEach(async () => { await unmount(); });

function Leave() {
  const { confirmLeave } = useUnsavedChanges();
  return <button type="button" onClick={() => void confirmLeave()}>try to leave</button>;
}
async function mount(node: ReactNode) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
    <SaveBarScope>{node}<Leave /></SaveBarScope><ConfirmHost />
  </MemoryRouter></QueryClientProvider>));
  await settle();
  unmount = async () => { await act(async () => root.unmount()); client.clear(); host.remove(); unmount = async () => {}; };
  return host;
}
const find = (name: string) => [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name);
const click = async (name: string) => {
  const found = find(name);
  assert.ok(found, `Missing ${name} button`);
  await act(async () => found.click());
  await settle();
};
const type = async (selector: string, value: string) => {
  const input = document.querySelector(selector) as unknown as HTMLInputElement;
  assert.ok(input, `Missing ${selector}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
};
const asks = () => /without saving\?/.test(document.body.textContent ?? "");

for (const [name, Page, path, missing, empty] of [
  ["Integrations", IntegrationConnections, /\/integrations(\?|$)/, /Apps couldn't be loaded/, /0 connected/],
  ["Host access", HostAccessPage, /host/, /couldn't be loaded/, /No hosts yet/],
  ["Helper PCs", HelperPcsPage, /helper-pcs/, /couldn't be loaded/, /No helper PCs yet/],
  ["MCP servers", McpServersPage, /mcp/, /couldn't be loaded/, /No (custom )?(MCP )?servers/i],
] as const) test(`${name}: a failed load says so, offers Retry and claims nothing is there`, async () => {
  reply = (url) => path.test(url) ? refused() : null;
  const host = await mount(<Page />);
  assert.match(host.textContent ?? "", missing);
  assert.doesNotMatch(host.textContent ?? "", empty);
  assert.ok([...host.querySelectorAll("button")].some((b) => /^Retry/.test(b.getAttribute("aria-label") ?? b.textContent ?? "")));
});

test("a load that never got an answer says so in our words, not the browser's", async () => {
  reply = (url) => { if (/mcp/.test(url)) throw new TypeError("Failed to fetch"); return null; };
  const host = await mount(<McpServersPage />);
  assert.match(host.textContent ?? "", /Couldn't reach BawtHub/);
  assert.doesNotMatch(host.textContent ?? "", /Failed to fetch/);
});

test("Integrations: Retry brings the list back", async () => {
  let down = true;
  reply = (url) => /\/integrations(\?|$)/.test(url) ? down ? refused() : Response.json({ integrations: [] }) : null;
  const host = await mount(<IntegrationConnections />);
  down = false;
  await click("Retry loading apps");
  assert.doesNotMatch(host.textContent ?? "", /couldn't be/);
  assert.match(host.textContent ?? "", /0 connected/);
});

test("a half-typed API key is asked about before leaving", async () => {
  await mount(<ApiKeyFlow providerId="sample" />);
  await click("try to leave");
  assert.ok(!asks());
  await type("#provider-key-sample", "typed");
  await click("try to leave");
  assert.ok(asks());
  await click("Stay");
  assert.equal((document.querySelector("#provider-key-sample") as unknown as HTMLInputElement).value, "typed");
});

test("OAuth setup: Cancel puts the saved client back", async () => {
  const item = {
    id: "youtube", label: "YouTube", description: "", configured: true, auth_method: "oauth", requirements: "", limitations: "", scopes: [],
    client: { client_id: "saved-client", has_client_secret: true, redirect_uri: "https://hub.example.com/cb" },
    connection: { connected: false },
  } as unknown as IntegrationDescriptor;
  await mount(<OAuthIntegrationPanel item={item} returnTo="/" onChanged={async () => {}} />);
  await click("Configure");
  await type("form input", "half-typed");
  await click("Cancel");
  await click("Configure");
  assert.equal((document.querySelector("form input") as unknown as HTMLInputElement).value, "saved-client");
  await click("try to leave");
  assert.ok(!asks());
});

test("Keep notes: closing a half-written note asks, and Keep editing keeps it", async () => {
  reply = (url) => /keep/.test(url) ? Response.json({ notes: [] }) : null;
  await mount(<KeepNotesPanel integrationId="google-keep" notify={() => {}} />);
  await click("New note");
  await click("Close");
  assert.ok(!document.querySelector('[placeholder="Untitled"]'), "an untouched note just closes");
  await click("New note");
  await type('[placeholder="Untitled"]', "Groceries");
  await click("Close");
  assert.ok(asks());
  await click("Keep editing");
  assert.equal((document.querySelector('[placeholder="Untitled"]') as unknown as HTMLInputElement).value, "Groceries");
  await click("Cancel");
  await click("Discard");
  assert.ok(!document.querySelector('[placeholder="Untitled"]'));
});

for (const connected of [false, true]) test(`Nextcloud: removing the last mapping says the bot is still in the room (account ${connected ? "connected" : "disconnected"})`, async () => {
  let bindings = [{ bot_id: "sample", room_token: "room1", nextcloud_bot_id: 1, enabled: true, has_signing_secret: true, state: "verified", inbound_verified: true, outbound_verified: true }];
  reply = (url, method) => {
    if (!/nextcloud-talk/.test(url)) return null;
    if (method === "DELETE") {
      bindings = [];
      return Response.json({ disconnected: true, remote_disabled: false, remote_status: "failed", remote_message: "Sample reason." });
    }
    if (/rooms/.test(url)) return Response.json({ rooms: [] });
    if (/bots/.test(url)) return Response.json({ bots: [] });
    return Response.json({
      instance_url: "https://cloud.example.com", account: connected ? { id: "sam", display_name: "Sam" } : null, account_connected: connected,
      provisioning: { available: true, reason: null }, bindings, delivery_verified: true,
    });
  };
  const host = await mount(<NextcloudTalkPanel onChanged={async () => {}} />);
  await click("Disconnect mapping");
  assert.match(document.body.textContent ?? "", /Disconnect sample from its Talk room\?/);
  await click("Disconnect");
  assert.ok(!find("Disconnect mapping"));
  assert.match(host.textContent ?? "", /still enabled in Nextcloud. Sample reason/);
});
