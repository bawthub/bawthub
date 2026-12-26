import assert from "node:assert/strict";
import { after, before, mock, test, type TestContext } from "node:test";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import React, { act } from "react";

const win = new Window({ url: "https://hub.example.com/settings/profile" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const path = "/api/auth/bot-inspection";
const botPath = `${path}/sample-bot`;
const profileId = "sample-owner";
const setup = {
  bots: [{ id: "other-bot", name: "Other Bot" }, { id: "sample-bot", name: "Sample Bot" }],
  available: true,
  durationMinutes: 30,
};
let BotInspectionSection: typeof import("./BotInspectionSection").default;
let createRoot: typeof import("react-dom/client").createRoot;

before(async () => {
  mock.module("@/lib/bots/useBotIcon", { namedExports: { useBotIcon: () => () => null } });
  notifyManager.setScheduler(queueMicrotask);
  ({ default: BotInspectionSection } = await import("./BotInspectionSection"));
  ({ createRoot } = await import("react-dom/client"));
});
after(() => win.happyDOM.close());

async function render(t: TestContext, responses: Record<string, Response>) {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${url}`;
    calls.push(request);
    const response = responses[request];
    assert.ok(response, `Unexpected request: ${request}`);
    return response;
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  });
  await act(async () => root.render(
    <QueryClientProvider client={client}><BotInspectionSection profileId={profileId} /></QueryClientProvider>,
  ));
  return { host, calls, client };
}

async function selectBot(host: HTMLElement, label = "Sample Bot (sample-bot)") {
  const trigger = host.querySelector<HTMLButtonElement>('[role="combobox"]');
  assert.ok(trigger);
  await act(async () => trigger.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent === label);
  assert.ok(option);
  await act(async () => option.click());
}

function action(host: HTMLElement, label: string) {
  const button = [...host.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
  assert.ok(button, `Missing action: ${label}`);
  return button;
}

for (const status of [401, 403, 404]) {
  test(`setup returning ${status} hides inspection controls`, async (t) => {
    const { host, calls, client } = await render(t, { [`GET ${path}`]: new Response(null, { status }) });
    assert.equal(client.getQueryData(["bot-inspection", profileId]), null, "setup settled as hidden, not loading");
    assert.equal(host.childElementCount, 0);
    assert.deepEqual(calls, [`GET ${path}`]);
  });
}

test("the owner explicitly authorizes and revokes only the selected bot", async (t) => {
  const { host, calls } = await render(t, {
    [`GET ${path}`]: Response.json(setup),
    [`GET ${botPath}`]: Response.json({ status: "authorization_required" }),
    [`POST ${botPath}`]: Response.json({ status: "connected", expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() }),
    [`DELETE ${botPath}`]: new Response(null, { status: 204 }),
  });
  assert.match(host.textContent ?? "", /read-only.*30 minutes/);
  assert.deepEqual(calls, [`GET ${path}`]);
  await selectBot(host);
  assert.deepEqual(calls, [`GET ${path}`, `GET ${botPath}`]);
  await act(async () => action(host, "Authorize Tasks snapshot").click());
  assert.match(host.querySelector('[role="status"]')?.textContent ?? "", /^Connected until /);
  await act(async () => action(host, "Revoke access").click());
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Access revoked.");
  assert.deepEqual(calls, [`GET ${path}`, `GET ${botPath}`, `POST ${botPath}`, `DELETE ${botPath}`]);
});

test("a renderer outage disables new authorization but does not prevent revocation", async (t) => {
  const { host, calls } = await render(t, {
    [`GET ${path}`]: Response.json({ ...setup, available: false }),
    [`GET ${botPath}`]: Response.json({ status: "connected", expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() }),
    [`DELETE ${botPath}`]: new Response(null, { status: 204 }),
  });
  await selectBot(host);
  const revoke = action(host, "Revoke access");
  assert.equal(revoke.disabled, false);
  await act(async () => revoke.click());
  assert.equal(action(host, "Authorize Tasks snapshot").disabled, true);
  assert.deepEqual(calls, [`GET ${path}`, `GET ${botPath}`, `DELETE ${botPath}`]);
});

test("the expiry indicator changes at the deadline without polling", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date("2026-01-01T12:00:00Z") });
  const { host, calls } = await render(t, {
    [`GET ${path}`]: Response.json(setup),
    [`GET ${botPath}`]: Response.json({ status: "connected", expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  });
  await selectBot(host);
  await act(async () => t.mock.timers.tick(59_999));
  assert.equal(action(host, "Revoke access").disabled, false);
  await act(async () => t.mock.timers.tick(1));
  assert.equal(host.querySelector('[role="status"]')?.textContent, "Access expired.");
  assert.equal(action(host, "Authorize Tasks snapshot").disabled, false);
  assert.deepEqual(calls, [`GET ${path}`, `GET ${botPath}`]);
});

test("choosing no bot again hides the status and action without changing access", async (t) => {
  const { host, calls } = await render(t, {
    [`GET ${path}`]: Response.json(setup),
    [`GET ${botPath}`]: Response.json({ status: "authorization_required" }),
  });
  await selectBot(host);
  action(host, "Authorize Tasks snapshot");
  await selectBot(host, "Choose a bot");
  assert.ok(!host.querySelector('[role="status"]'));
  assert.equal([...host.querySelectorAll("button")].some((b) => /Authorize|Revoke/.test(b.textContent ?? "")), false);
  assert.deepEqual(calls, [`GET ${path}`, `GET ${botPath}`]);
});
