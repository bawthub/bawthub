import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { Window } from "happy-dom";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emitAppEvent } from "@/lib/appEvents";
import type { ComputerAccessRequest } from "@/lib/computerAccess";
import type { AwayNetwork, AwaySetup, AwayView } from "@/lib/awayAccess";

const ADDRESS = "https://hub.example.test";
const ROUTE = "192.168.1.20/32";
const COMPUTER = "Mozilla/5.0 (X11; Linux x86_64)";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/143.0 Mobile";

const window = new Window({ url: `${ADDRESS}/settings/phone-app` });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const network = (state: AwayNetwork["state"], rest: Partial<AwayNetwork> = {}): AwayNetwork => ({ state, signInReady: false, shared: [], approved: [], ...rest });
const setup = (rest: Partial<AwaySetup> = {}): AwaySetup => ({ path: "bot", botId: "jo", step: "prepare", askedAt: new Date().toISOString(), ...rest });
const base: AwayView = {
  botSetup: true, system: "linux", computer: "home-server", homeRoute: ROUTE, network: network("absent"),
  setup: null, lastCheck: null, canManage: true, canSignIn: true,
};

const request = (turnId: string): ComputerAccessRequest => ({ botId: "jo", userId: "casey", turnId, task: null, messageId: null });

// Once for the file: the card keeps the first module it was given.
let asks = 0;
let ask: (bot: { slug: string }, body: string) => unknown = () => null;
mock.module("@/app/chat/directMessage/useAskBot", {
  namedExports: { useAskBot: () => async (bot: { slug: string }, body: string) => { ask(bot, body); return { ok: true, messageId: `ask-${++asks}` }; } },
});

/** The card over a server that starts at `start`; `writes` is what it was sent and `said` what a bot was told. */
async function mount(t: test.TestContext, start: Partial<AwayView> = {}, { device = COMPUTER, allowed = true, address = ADDRESS as string | null, requests = [] as ComputerAccessRequest[], accessReady = Promise.resolve(), reach = (): boolean => true } = {}) {
  Object.defineProperty(window.navigator, "userAgent", { configurable: true, value: device });
  notifyManager.setScheduler(queueMicrotask);
  const said: string[] = [];
  ask = (bot, body) => said.push(`${bot.slug}: ${body}`);
  const { createRoot } = await import("react-dom/client");
  const { useChatStore } = await import("@/app/chat/useChatStore");
  const { useAppStore } = await import("@/lib/useAppStore");
  useAppStore.setState({ selectedUser: "casey" });
  const { default: AwayFromHome } = await import("./AwayFromHome");
  const { default: ComputerAccessPopup } = await import("@/app/computerAccess/ComputerAccessPopup");
  let view: AwayView = { ...base, ...start };
  const writes: unknown[] = [];
  const putOff: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, string | null> : null;
    if (url === "/api/chat/bots") return Response.json({ data: [{ slug: "jo", name: "Jo", agent_backend: "claude-code", tags: [], capabilities: ["coordinate"] }] });
    if (url.startsWith("/api/computer-access")) {
      await accessReady;
      if (url.endsWith("/dismiss")) {
        putOff.push(body!.turnId!);
        requests = requests.filter((request) => request.turnId !== body!.turnId);
        return Response.json({ allowed, requests, canManage: true, dismissed: true });
      }
      if (init?.method) allowed = (body as unknown as { allowed: boolean }).allowed;
      return Response.json({ allowed, decided: true, requests, canManage: true, ...(!init?.method && { host: { system: "linux", computer: "home-server", account: "alex" } }) });
    }
    if (!url.startsWith("/api/system/away")) return Response.json({});
    if (init?.method) writes.push([init.method, url.replace("/api/system/away", ""), body]);
    if (init?.method === "PUT") view = { ...view, setup: setup({ path: body!.botId ? "bot" : "manual", botId: body!.botId, step: body!.step as AwaySetup["step"] }) };
    if (init?.method === "DELETE") view = { ...view, setup: null };
    if (init?.method === "POST") {
      if (!reach()) throw new TypeError("Failed to fetch");
      view = { ...view, setup: null, lastCheck: { at: new Date().toISOString(), path: body!.path as "bot", route: view.homeRoute } };
    }
    return Response.json(view);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><AwayFromHome address={address} /><ComputerAccessPopup /></MemoryRouter></QueryClientProvider>));
  await act(async () => {});
  const button = (label: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === label);
  return {
    host, writes, said, button, putOff,
    /** Jo asks for the computer: in the turn this page's last message started, or in another one. */
    asksFor: (turnId: string, ownTurn: boolean) => act(async () => {
      if (ownTurn) useChatStore.getState().setTurnMessageMapping("jo", turnId, `ask-${asks}`);
      requests = [...requests, request(turnId)];
      emitAppEvent("app:computer-access-changed", { access: { allowed, decided: true, requests } });
    }),
    text: () => host.textContent ?? "",
    press: (label: string) => act(async () => { assert.ok(button(label), `no “${label}” in: ${host.textContent}`); button(label)!.focus(); button(label)!.click(); }),
    // Another window, the bot or the container changed something.
    server: (next: Partial<AwayView>) => act(async () => { view = { ...view, ...next }; emitAppEvent("app:away-network-changed", { view }); }),
  };
}

test("a bot sets it up, and each step follows what the computer reports", async (t) => {
  const card = await mount(t);
  assert.match(card.text(), /Not checked.*Use a VPN to your home.*hub\.example\.test/);
  await card.press("Ask Jo to set up Tailscale");
  assert.deepEqual(card.writes, [["PUT", "/setup", { botId: "jo", step: "prepare" }]]);
  assert.equal(card.said.length, 1);
  assert.match(card.said[0], /^jo: .*bh away start/);
  assert.match(card.text(), /Step 1 of 5.*Waiting for Jo/);
  assert.equal(document.activeElement?.tagName, "H2", "the next step takes the focus its button had");

  await card.server({ network: network("sign_in", { signInReady: true }) });
  assert.match(card.text(), /Step 2 of 5.*Others on that network could reach services on home-server/);
  const signIn = [...card.host.querySelectorAll("a")].find((el) => /Sign in to Tailscale/.test(el.textContent ?? ""));
  assert.equal(signIn?.getAttribute("href"), "/api/system/away/sign-in");
  assert.match(card.text(), /starts on a trial.*Personal \(\$0\)/);

  await card.server({ network: network("running", { shared: [ROUTE] }) });
  assert.match(card.text(), /Waiting for approval.*Step 3 of 5.*Select only 192\.168\.1\.20\/32/);
  assert.ok(!card.button("I approved it"), "Tailscale says when it is approved");

  await card.server({ network: network("running", { shared: [ROUTE], approved: [ROUTE] }) });
  assert.match(card.text(), /Step 4 of 5.*Connect your phone/);
  assert.doesNotMatch(card.text(), /Phone check passed/, "approval alone is not success");
  await card.press("My phone is connected");
  assert.match(card.text(), /Step 5 of 5.*Test from your phone/);
  assert.ok(!card.button("Test this phone"), "a computer can't stand in for the phone");
});

test("computer access is asked for once, for all bots, and only when it is off", async (t) => {
  const card = await mount(t, { setup: setup() }, { allowed: false });
  assert.match(card.text(), /Jo needs computer access.*Off.*Bots don’t have access to home-server as alex/);
  await card.press("Authorize");
  assert.match(document.body.textContent ?? "", /Let all bots sign in to home-server as alex\?/);
  await act(async () => [...document.querySelectorAll("[role=dialog] button")].find((el) => el.textContent === "Allow all bots")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }) as unknown as Event));
  assert.match(card.text(), /Waiting for Jo/);
  assert.doesNotMatch(card.text(), /needs computer access/);
});

test("a bot that takes too long can be asked again or left out", async (t) => {
  const card = await mount(t, { setup: setup({ askedAt: new Date(Date.now() - 120_000).toISOString() }) });
  await act(async () => { await new Promise((done) => { setTimeout(done, 5); }); });
  assert.match(card.text(), /Still waiting for Jo/);
  await card.press("Set it up myself");
  assert.match(card.text(), /Step 1 of 4.*Sign in on both devices.*starts on a trial.*Personal \(\$0\)/);
});

test("a setup started without this page is followed to the phone test", async (t) => {
  const card = await mount(t, { setup: setup({ botId: null }), network: network("sign_in", { signInReady: true, shared: [ROUTE] }) });
  assert.match(card.text(), /Tailscale is running\. Waiting for sign-in.*Sign in to Tailscale/);
  await card.server({ network: network("running", { shared: [ROUTE], approved: [ROUTE] }) });
  await card.press("My phone is connected");
  assert.deepEqual(card.writes, [["PUT", "/setup", { botId: "jo", step: "check" }]]);
});

test("cancelling tells the bot to stop only what it started", async (t) => {
  const early = await mount(t, { setup: setup() });
  await early.press("Cancel setup");
  assert.deepEqual([early.writes, early.said], [[["DELETE", "/setup", null]], []]);
  assert.match(early.text(), /Need a home VPN/);

  t.mock.restoreAll();
  const running = await mount(t, { setup: setup(), network: network("sign_in", { signInReady: true }) });
  await running.press("Cancel setup");
  assert.match(running.said.join(), /bh away stop/);
});

test("ending the bot's setup puts off only what that setup asked for", async (t) => {
  for (const leave of ["Not now", "Set up Tailscale without bot access"]) {
    const card = await mount(t, {}, { allowed: false });
    await card.press("Ask Jo to set up Tailscale");
    await card.asksFor("turn-setup", true);
    await card.asksFor("turn-other", false);
    await card.press(leave);
    assert.deepEqual(card.putOff, ["turn-setup"], leave);
    t.mock.restoreAll();
  }
  // Someone else's window started it: nothing says which question is its own.
  const unknown = await mount(t, { setup: setup() }, { allowed: false });
  await unknown.asksFor("turn-unknown", false);
  await unknown.press("Not now");
  assert.deepEqual(unknown.putOff, []);
  t.mock.restoreAll();
  // Jo already had a question open in that chat, and a second one would join it.
  const joined = await mount(t, {}, { allowed: false, requests: [request("turn-before")] });
  await joined.press("Ask Jo to set up Tailscale");
  await joined.asksFor("turn-joined", true);
  await joined.press("Not now");
  assert.deepEqual(joined.putOff, []);
});

test("what Tailscale sees is said before anyone signs in, access on or off", async (t) => {
  const on = await mount(t);
  assert.match(on.text(), /alongside BawtHub on home-server.*Tailscale sees your account/);
  t.mock.restoreAll();
  const off = await mount(t, {}, { allowed: false });
  assert.doesNotMatch(off.text(), /Tailscale sees your account/, "the access step says it instead");
  await off.press("Ask Jo to set up Tailscale");
  assert.match(off.text(), /needs computer access.*Tailscale sees your account/);
});

test("the bot can't be asked before it is known whether the notice is due", async (t) => {
  let ready = () => {};
  const card = await mount(t, {}, { accessReady: new Promise<void>((done) => { ready = done; }) });
  assert.match(card.text(), /Need a home VPN\?.*Checking…/);
  assert.ok(!card.button("Ask Jo to set up Tailscale"));
  assert.ok(card.button("Set it up myself"), "the way without a bot needn't wait");
  await act(async () => { ready(); await new Promise((done) => { setTimeout(done, 5); }); });
  assert.match(card.text(), /Tailscale sees your account.*Ask Jo to set up Tailscale/);
});

test("a check passed on another phone says nothing about this one", async (t) => {
  const passed = { lastCheck: { at: "2026-01-01T12:00:00Z", path: "vpn", route: null } } as const;
  const phone = await mount(t, passed, { device: ANDROID });
  await phone.press("Details");
  assert.match(phone.text(), /Last phone check passed at/);
  assert.doesNotMatch(phone.text(), /Your phone reached|No more setup/);
  await phone.press("Test this phone");
  await act(async () => (phone.host.querySelector("input[type=checkbox]") as HTMLInputElement).click());
  await phone.press("Test this phone");
  assert.match(phone.text(), /No more setup.*Your phone reached BawtHub|Your phone reached BawtHub.*No more setup/);
  t.mock.restoreAll();
  const computer = await mount(t, passed);
  await computer.press("Details");
  assert.match(computer.text(), /To check another phone, open Settings › Phone app › Away from home/);
  assert.ok(!computer.button("Test this phone"));
});

test("the computer says where the test is on the phone", async (t) => {
  const card = await mount(t);
  await card.press("Check my VPN");
  assert.match(card.text(), /open Settings › Phone app › Away from home in BawtHub while still on Wi-Fi\. Choose Check my VPN/);
});

test("by hand, each computer gets its own command, for one address", async (t) => {
  for (const [system, says] of [["windows", /PowerShell in Windows, not WSL.*\$?tailscale set --advertise-routes=192\.168\.1\.20\/32/], ["mac", /Terminal on your Mac.*Tailscale\.app/], ["linux", /IP forwarding.*sudo tailscale set/]] as const) {
    const card = await mount(t, { system, botSetup: system === "linux" });
    assert.equal(!!card.button("Ask Jo to set up Tailscale"), system === "linux");
    await card.press("Set it up myself");
    await card.press("Both devices are signed in");
    assert.match(card.text(), says);
    await card.press("Already sharing another address?");
    assert.match(card.text(), /Nothing has been changed/);
    await card.press("Back");
    await card.press("I ran the command");
    await card.press("I approved it");
    assert.match(card.text(), /Step 4 of 4/);
    assert.deepEqual(card.said, []);
    t.mock.restoreAll();
  }
});

test("the phone's own test is the only thing that says it works", async (t) => {
  const card = await mount(t, {}, { device: ANDROID });
  await card.press("Check my VPN");
  assert.ok(card.button("Test this phone")!.disabled, "not before Wi-Fi is off");
  await act(async () => (card.host.querySelector("input[type=checkbox]") as HTMLInputElement).click());
  await card.press("Test this phone");
  assert.deepEqual(card.writes, [["POST", "/check", { path: "vpn" }]]);
  assert.match(card.text(), /Phone check passed.*Your phone reached BawtHub.*not a call/);
  await card.press("Hide details");
  assert.doesNotMatch(card.text(), /Your phone reached/);
});

test("a test under way can be cancelled", async (t) => {
  const card = await mount(t, {}, { device: ANDROID, reach: () => false });
  await card.press("Check my VPN");
  await act(async () => (card.host.querySelector("input[type=checkbox]") as HTMLInputElement).click());
  await card.press("Test this phone");
  assert.match(card.text(), /Checking from this phone/);
  await card.press("Cancel test");
  await act(async () => { await new Promise((done) => { setTimeout(done, 2_100); }); });
  assert.ok(card.button("Test this phone"));
  assert.doesNotMatch(card.text(), /passed|couldn’t reach/);
});

test("a changed address and a stopped Tailscale say so by themselves", async (t) => {
  const card = await mount(t, { lastCheck: { at: "2026-01-01T12:00:00Z", path: "bot", route: ROUTE }, network: network("running", { shared: [ROUTE], approved: [ROUTE] }) });
  assert.match(card.text(), /Last phone check passed/);
  await card.server({ homeRoute: "192.168.1.31/32" });
  assert.match(card.text(), /Not working.*Previously192\.168\.1\.20\/32Now192\.168\.1\.31\/32/);
  await card.server({ homeRoute: ROUTE, network: network("stopped") });
  assert.match(card.text(), /Tailscale stopped on home-server/);
  await card.press("Ask Jo to start it");
  assert.equal(card.said.length, 1);
});

test("someone who isn't an admin can check a VPN but not change the setup", async (t) => {
  const card = await mount(t, { canManage: false, canSignIn: false });
  assert.deepEqual([...card.host.querySelectorAll("button")].map((el) => el.textContent), ["Check my VPN"]);
  await card.server({ setup: setup() });
  assert.match(card.text(), /Jo is setting this up/);
  assert.equal(card.host.querySelectorAll("button").length, 0);
});

test("without an address at home there is nothing to reach yet", async (t) => {
  const card = await mount(t, {}, { address: null });
  assert.match(card.text(), /Finish setting up your home address first/);
  assert.equal(card.host.querySelectorAll("button").length, 0);
});
