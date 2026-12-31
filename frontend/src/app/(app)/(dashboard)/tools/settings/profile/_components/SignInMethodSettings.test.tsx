import assert from "node:assert/strict";
import { after, afterEach, before, mock, test } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";

const win = new Window({ url: "https://hub.example.com/ops/system" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("@/lib/notifications/liveRefresh", { namedExports: { useLiveRefresh() {} } });

const home = {
  authority: "hub.example.com",
  homeNetwork: { enabled: false, cidrs: [] as string[], excludedUserIds: [] as string[], allowedHosts: [] as string[] },
  trustedProxies: [] as string[], revision: 3,
  request: { clientIp: "172.19.0.6", hops: ["192.168.1.42", "10.0.0.2", "172.19.0.6"], throughEdge: false },
  people: [{ id: "a", name: "Alex", admin: false }, { id: "g", name: "Guest", admin: false }, { id: "o", name: "Owner", admin: true }],
};
const authelia = { providerId: "authelia", displayName: "Authelia", clientId: "bawthub", discoveryUrl: "https://auth.example.com/.well-known/openid-configuration" };
const oidc = {
  revision: 7, providers: [authelia],
  google: { redirectUri: "https://hub.example.com/api/auth/callback/google", error: null, provider: { ...authelia, providerId: "google" } },
};
let sections: { Home: React.ComponentType; Providers: React.ComponentType };
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | null = null;
let client: QueryClient | null = null;
before(async () => {
  sections = {
    Home: (await import("./HomeNetworkSettings")).HomeNetworkSettings,
    Providers: (await import("./OtherSignInProviders")).OtherSignInProviders,
  };
  ({ createRoot } = await import("react-dom/client"));
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  client?.clear();
  client = null;
  document.body.replaceChildren();
});
after(() => win.happyDOM.close());

async function render(Section: React.ComponentType, key: string, view: unknown) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["auth", key], view);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<QueryClientProvider client={client!}><Section /></QueryClientProvider>));
}
const text = () => document.body.textContent ?? "";
function button(label: string) {
  const item = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  assert.ok(item, `Missing button: ${label}`);
  return item;
}
const click = (item: HTMLElement) => act(async () => item.click());
async function type(selector: string, value: string) {
  const input = win.document.querySelector(selector);
  assert.ok(input instanceof win.HTMLInputElement, `Missing input: ${selector}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
  });
}

for (const kind of ["off", "sign-in", "forbidden"] as const) {
  test(`home network has no controls when ${kind}, and other providers stay hidden`, async () => {
    await render(sections.Home, "home-network-settings", { kind });
    assert.match(text(), /Home network sign-in/);
    assert.ok(document.querySelector("input") === null);
    assert.ok(document.querySelector("button") === null);
    await act(async () => root!.unmount());
    root = null;
    await render(sections.Providers, "oidc-settings", { kind });
    assert.doesNotMatch(text(), /Other sign-in providers/);
  });
}

test("suggestions fill in proxies, then the device's network, and save one revisioned change", async (t) => {
  const bodies: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "PUT") bodies.push(JSON.parse(String(init.body)));
    return Response.json(home);
  });
  await render(sections.Home, "home-network-settings", { kind: "admin", settings: home });
  assert.equal(button("Save").disabled, true);
  assert.match(text(), /Owner is an admin and always signs in/);
  assert.match(text(), /came through 10\.0\.0\.2, then 172\.19\.0\.6/);
  assert.doesNotMatch(text(), /connecting from/, "the device isn't known until its proxies are trusted");
  await click(document.querySelector<HTMLElement>('input[type="checkbox"]')!);
  await click(button("Trust these"));
  assert.match(text(), /connecting from 192\.168\.1\.42/);
  await click(button("Add 192.168.1.0/24"));
  await click(button("Guest"));
  await click(button("Save"));
  assert.deepEqual(bodies, [{
    homeNetwork: { enabled: true, cidrs: ["192.168.1.0/24"], excludedUserIds: ["g"], allowedHosts: ["hub.example.com"] },
    trustedProxies: ["10.0.0.2/32", "172.19.0.6/32"], expectedRevision: 3,
  }]);
  assert.match(text(), /Saved\./);
});

test("a proxy that names no device never becomes a suggested home range", async () => {
  for (const trustedProxies of [[], ["172.19.0.6/32"]]) {
    await render(sections.Home, "home-network-settings", { kind: "admin", settings: {
      ...home, trustedProxies, request: { clientIp: "172.19.0.6", hops: ["172.19.0.6"], throughEdge: false },
    } });
    assert.doesNotMatch(text(), /Add 172|connecting from/);
    assert.equal(/set it to send X-Forwarded-For/.test(text()), !trustedProxies.length);
    await act(async () => root!.unmount());
    root = null;
  }
});

test("a failed save keeps the edits and says why", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 409 }));
  await render(sections.Home, "home-network-settings", { kind: "admin", settings: home });
  await click(button("Guest"));
  await click(button("Save"));
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /changed somewhere else/);
  assert.ok(button("Guest (hidden)"));
  await click(button("Discard changes"));
  assert.ok(button("Guest"));
});

test("a provider is added with its redirect URI and removed only after confirming", async (t) => {
  const bodies: { providers: unknown[]; secrets?: unknown }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "PUT") bodies.push(JSON.parse(String(init.body)));
    return Response.json(oidc);
  });
  await render(sections.Providers, "oidc-settings", { kind: "admin", settings: oidc });
  assert.match(text(), /auth\.example\.com · client bawthub/);
  await click(button("Add provider"));
  assert.equal(button("Save provider").disabled, true);
  await type('[role="dialog"] input[placeholder="Authelia"]', "Key Cloak");
  await type('[role="dialog"] input[type="url"]', "https://kc.example.com/.well-known/openid-configuration");
  await type('[role="dialog"] input[maxlength="256"]', "hub");
  assert.equal(button("Save provider").disabled, true, "a new provider needs its secret");
  await type('[role="dialog"] input[data-secret-field]', "typed-secret");
  assert.match(text(), /https:\/\/hub\.example\.com\/api\/auth\/callback\/key-cloak/);
  await click(button("Save provider"));
  assert.deepEqual(bodies[0], {
    providers: [authelia, { providerId: "key-cloak", displayName: "Key Cloak", clientId: "hub", discoveryUrl: "https://kc.example.com/.well-known/openid-configuration" }],
    expectedRevision: 7, secrets: { "key-cloak": "typed-secret" },
  });
  assert.ok(document.querySelector('[role="dialog"]') === null);
  await click(button("Edit"));
  await click(button("Remove provider"));
  assert.equal(bodies.length, 1);
  await click(button("Remove"));
  assert.deepEqual(bodies[1], { providers: [], expectedRevision: 7 });
});
