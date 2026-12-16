import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import React, { act } from "react";

const win = new Window({ url: "https://hub.example.test/settings/you" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let ConnectedAppsSection: typeof import("./ConnectedAppsSection").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  notifyManager.setScheduler(queueMicrotask);
  ({ default: ConnectedAppsSection } = await import("./ConnectedAppsSection"));
  ({ createRoot } = await import("react-dom/client"));
});
after(() => win.happyDOM.close());

async function render(t: TestContext, resource: string | null, status = 201) {
  const posts: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/auth/connected-apps") return Response.json({ apps: [], claudeCodeResource: resource });
    assert.equal(url, "/api/auth/oauth2/create-client");
    posts.push(init);
    return Response.json({ client_id: "public_fixture", token_endpoint_auth_method: "none" }, { status });
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  });
  await act(async () => root.render(<QueryClientProvider client={client}><ConnectedAppsSection /></QueryClientProvider>));
  const button = (label: string) => [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
  return { host, posts, button };
}

const resource = "http://localhost:8001/mcp";
test("Connect explicitly registers a public loopback client and offers its local CLI command", async (t) => {
  const { host, posts, button } = await render(t, resource);
  assert.equal(posts.length, 0);
  const connect = button("Connect Claude Code");
  assert.ok(connect);
  await act(async () => connect.click());
  assert.equal(posts.length, 1);
  assert.equal(posts[0].method, "POST");
  assert.equal(posts[0].credentials, "same-origin");
  assert.deepEqual(JSON.parse(String(posts[0].body)), {
    client_name: "Claude Code", application_type: "native",
    redirect_uris: ["http://localhost:53682/callback"], token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: "openid offline_access mcp",
  });
  assert.match(host.textContent ?? "", /Client ID: public_fixture/);
  assert.match(host.textContent ?? "", /on the machine running the BawtHub MCP server/);
  assert.equal(host.querySelector("pre")?.textContent,
    "claude mcp add --scope local --transport http --client-id 'public_fixture' --callback-port 53682 bawthub-oauth 'http://localhost:8001/mcp'");
  assert.ok(button("Copy command"));
});

test("an inactive OAuth deployment has no Connect button", async (t) => {
  const { button, posts } = await render(t, null);
  assert.equal(button("Connect Claude Code"), undefined);
  assert.equal(posts.length, 0);
});

test("an expired session offers no command and asks the user to sign in again", async (t) => {
  const { host, button } = await render(t, resource, 401);
  const connect = button("Connect Claude Code");
  assert.ok(connect);
  await act(async () => connect.click());
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Sign in to BawtHub again/);
  assert.ok(![...host.querySelectorAll("pre")].some((pre) => pre.textContent?.startsWith("claude ")));
});

test("Codex gets its own add command for the public MCP URL (TASK-3282)", async (t) => {
  const { host, button, posts } = await render(t, "https://mcp.example.test/mcp");
  const codex = [...host.querySelectorAll("pre")].map((pre) => pre.textContent);
  assert.deepEqual(codex, ["codex mcp add bawthub --url 'https://mcp.example.test/mcp'"]);
  assert.match(host.textContent ?? "", /codex mcp login bawthub --no-browser/);
  assert.ok(button("Copy Codex command"));
  assert.equal(posts.length, 0, "Codex registers its own client");
});

test("no Codex command without an OAuth resource", async (t) => {
  const { button } = await render(t, null);
  assert.equal(button("Copy Codex command"), undefined);
});
