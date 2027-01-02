import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { Window } from "happy-dom";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emitAppEvent } from "@/lib/appEvents";
import type { ComputerHost } from "@/lib/computerAccess";
import { accessWording, listNames, STILL_WORKS } from "./wording";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const LINUX: ComputerHost = { system: "linux", computer: "home-server", account: "alex" };
const asks = (bot: string, user: string, turn: string, task: string | null = null, message: string | null = `m-${turn}`) =>
  ({ bot_id: bot, user_id: user, turn_id: turn, task, message_id: message });

type Start = { allowed?: boolean; decided?: boolean; requests?: ReturnType<typeof asks>[]; canManage?: boolean; asked?: boolean; fails?: boolean; forgets?: boolean; slow?: Promise<void> };

/** `view` beside the app's popup, over a server in `start`; `writes` is what it was sent. */
async function mount(t: test.TestContext, view: React.ReactNode, start: Start = {}) {
  notifyManager.setScheduler(queueMicrotask);
  const { createRoot } = await import("react-dom/client");
  const { useAppStore } = await import("@/lib/useAppStore");
  const { PreferencesContext } = await import("@/lib/preferences");
  const { default: Host } = await import("./ComputerAccessHost");
  const { closeAccessPopup } = await import("./popupStore");
  useAppStore.setState({ selectedUser: "casey" });
  const { canManage = true, fails = false } = start;
  let state = { allowed: start.allowed ?? false, decided: start.decided ?? false, requests: start.requests ?? [] };
  const writes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/chat/bots")) return Response.json({ data: [{ slug: "jo", name: "Jo" }, { slug: "kit", name: "Kit" }] });
    if (!url.startsWith("/api/computer-access")) return Response.json({});
    if (!init?.method) {
      const read = { ...state, canManage, host: LINUX };
      await start.slow;
      return Response.json(read);
    }
    const body = JSON.parse(String(init.body)) as { allowed?: boolean; turnId?: string };
    writes.push(body);
    if (fails) return Response.json({ error: "Couldn’t reach the setting." }, { status: 503 });
    if (body.turnId) state = { ...state, requests: state.requests.filter((request) => request.turn_id !== body.turnId) };
    else state = { allowed: body.allowed!, decided: true, requests: [] };
    return Response.json({ ...state, canManage, ...(body.turnId && { dismissed: true }) });
  });
  const saved: Record<string, unknown> = start.asked ? { "computer-access-asked": true } : {};
  const Prefs = ({ children }: { children: React.ReactNode }) => {
    const [, redraw] = React.useState(0);
    const value = { get: (key: string, or: unknown) => saved[key] ?? or, set: (key: string, next: unknown) => { if (!start.forgets) saved[key] = next; redraw((n) => n + 1); }, loading: false };
    return <PreferencesContext.Provider value={value as unknown as React.ContextType<typeof PreferencesContext>}>{children}</PreferencesContext.Provider>;
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => { await act(async () => { root.unmount(); closeAccessPopup(); }); client.clear(); host.remove(); });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><Prefs>{view}<Host /></Prefs></MemoryRouter></QueryClientProvider>));
  await act(async () => {});
  const popup = () => document.querySelector("[role=dialog]") as HTMLElement | null;
  const button = (label: string, within: Element = popup() ?? host) =>
    [...within.querySelectorAll("button")].find((el) => (el.getAttribute("aria-label") ?? el.textContent) === label) as HTMLButtonElement | undefined;
  return {
    writes, saved, popup, button,
    page: () => host.textContent ?? "",
    asked: () => popup()?.textContent ?? "",
    buttons: () => [...host.querySelectorAll("button")].map((el) => el.textContent),
    links: () => [...host.querySelectorAll("a")].map((a) => a.getAttribute("href")).filter((href) => href?.startsWith("/chat/")),
    press: (label: string) => act(async () => { const el = button(label); assert.ok(el, `no “${label}” in: ${document.body.textContent}`); el.focus(); el.click(); }),
    server: (next: Partial<typeof state>) => act(async () => { state = { ...state, ...next }; emitAppEvent("app:computer-access-changed", { access: state }); }),
  };
}

const row = async (props: { canTurnOff?: boolean; notNow?: boolean } = { canTurnOff: true }) => {
  const { default: Row } = await import("./ComputerAccessRow");
  return <Row {...props} />;
};

async function home() {
  const { default: Attention } = await import("@/app/(app)/(dashboard)/ComputerAccessAttention");
  const { useAccessState } = await import("./useAccessState");
  return function Home() {
    const { waiting, needsPerson } = useAccessState();
    return needsPerson ? <Attention requests={waiting} /> : null;
  };
}

test("each system says what access really gives, on any device", () => {
  const windows = accessWording({ system: "windows", computer: "OFFICE-PC", account: "alex" });
  assert.equal(windows.target, "BawtHub’s Linux system (WSL) on OFFICE-PC");
  assert.match(windows.scope, /can also give bots full administrator rights on OFFICE-PC, without Windows asking you/);
  const mac = accessWording({ system: "mac", computer: null, account: "alex" });
  assert.equal(mac.target, "the Mac running BawtHub as alex");
  assert.match(mac.scope, /change or delete files as alex/);
  assert.match(accessWording(LINUX).scope, /Docker can give bots full control of home-server/);
  assert.equal(accessWording(undefined).target, "the computer running BawtHub as the account that installed BawtHub");
  for (const system of ["linux", "mac", "windows"] as const) {
    const { target, uses, scope, details } = accessWording({ system, computer: null, account: null });
    assert.match(uses.join(" "), /files and projects.*run programs there.*fix BawtHub/, system);
    assert.equal(/phone/.test(uses.join(" ")), system === "linux", "a bot sets up the phone's way in only on Linux");
    assert.match(scope, /^The risk: /, system);
    assert.doesNotMatch([target, ...uses, scope, ...details].join(" "), /this (computer|PC|Mac|Windows)|null/i, system);
    assert.match(details.join(" "), /saved API keys and logins/, system);
  }
  assert.equal(listNames(["Jo", "Kit", "Al"]), "Jo, Kit and Al");
});

test("a new install is not set up, and only the popup's Allow turns access on", async (t) => {
  const view = await mount(t, await row());
  assert.match(view.page(), /Not set up.*Optional, but recommended\. Lets bots sign in to home-server as alex, to work on files, run programs and fix BawtHub there\. Many tasks need it/);
  assert.ok(view.popup() === null, "nobody asked, so nothing comes up");
  await view.press("Authorize");
  assert.match(view.asked(), /Let all bots sign in to home-server as alex\?Access stays on until you turn it off/);
  assert.equal(document.activeElement?.tagName, "H2");
  await view.press("Close without deciding");
  assert.ok(view.popup() === null);
  assert.deepEqual(view.writes, []);
  assert.match(view.page(), /Not set up/);
  await view.press("Authorize");
  await view.press("Allow all bots");
  assert.deepEqual(view.writes, [{ allowed: true }]);
  assert.ok(view.popup() === null);
  assert.match(view.page(), /On.*All bots can sign in to home-server as alex/, "the computer keeps its name after a change");
  await view.press("Turn off");
  assert.match(view.asked(), /Turn off access for all bots\?.*Earlier changes won’t be undone/);
  await view.press("Cancel");
  assert.equal(view.writes.length, 1);
  await view.press("Turn off");
  await act(async () => view.button("Turn off")!.click());
  assert.deepEqual(view.writes[1], { allowed: false });
  assert.match(view.page(), /Off.*Bots don’t have access to home-server as alex, so they can’t work on files, run programs or fix BawtHub there.*still work/);
});

for (const [start, press, says, last] of [
  [{}, "Authorize", /With access, bots can:.*BawtHub is built to run with this on/, "The risk: "],
  [{ allowed: true, asked: true }, "Review access", /With access, bots can:.*BawtHub is built to run with this on/, "The risk: "],
  [{ allowed: true, decided: true }, "Turn off", /Bots will no longer be able to:/, "Earlier changes"],
] as const) {
  test(`“${press}” says what is lost without access, and what isn't, before the risk`, async (t) => {
    const view = await mount(t, await row(), start);
    await view.press(press);
    const shown = [...view.popup()!.querySelectorAll("p, li")].filter((el) => !el.closest("details")).map((el) => el.textContent).join(" ");
    assert.match(shown, says);
    const order = [accessWording(LINUX).uses[0], STILL_WORKS, last].map((text) => shown.indexOf(text));
    assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], shown);
  });
}

test("the first bot to ask brings the popup up once", async (t) => {
  const view = await mount(t, null);
  assert.ok(view.popup() === null);
  await view.server({ requests: [asks("jo", "casey", "t1")] });
  assert.match(view.asked(), /Jo is waiting for access\. It stays on until you turn it off/);
  assert.equal(view.popup()!.querySelector("a")?.getAttribute("href"), "/chat/jo?message=m-t1&part=computer-access");
  await view.press("Close without deciding");
  assert.equal(view.saved["computer-access-asked"], true);
  await view.server({ requests: [asks("jo", "casey", "t1"), asks("kit", "robin", "t2")] });
  assert.ok(view.popup() === null);
  assert.deepEqual(view.writes, []);
});

test("closing it is enough even when saving that it asked fails", async (t) => {
  const view = await mount(t, null, { allowed: true, forgets: true });
  await view.press("Close without deciding");
  await view.server({});
  assert.ok(view.popup() === null);
});

test("allowing after Keep off says put-off tasks can resume, with none listed", async (t) => {
  const view = await mount(t, await row(), { requests: [asks("jo", "casey", "t1", "TASK-9")] });
  await view.press("Keep off");
  await view.press("Authorize");
  assert.doesNotMatch(view.asked(), /Jo/);
  const notice = [...view.popup()!.querySelectorAll("p")].find((p) => /Tasks waiting for access can resume, even ones you put off earlier/.test(p.textContent ?? ""));
  assert.ok(notice && !notice.closest("details"), "said before the choice, not under Details");
});

test("an install that was already on is asked about, and closing leaves it on", async (t) => {
  const view = await mount(t, await row({}), { allowed: true });
  assert.match(view.asked(), /Keep letting all bots sign in.*Access is already on\. Closing this leaves it on\. Turning it off may interrupt tasks that need it\./);
  await view.press("Close without deciding");
  assert.match(view.page(), /On · Review needed.*No approval was recorded/);
  await view.press("Review access");
  await view.press("Keep on");
  assert.deepEqual(view.writes, [{ allowed: true }]);
  assert.deepEqual(view.buttons(), [], "turning it off lives in Settings and Start");
});

test("it never comes up by itself for someone who can't decide, after a choice, or after it was closed", async (t) => {
  const waiting = [asks("jo", "casey", "t1")];
  for (const start of [{ canManage: false }, { decided: true }, { asked: true }]) {
    const view = await mount(t, null, { requests: waiting, ...start });
    assert.ok(view.popup() === null, JSON.stringify(start));
    t.mock.restoreAll();
  }
});

test("a choice made in another window closes the question", async (t) => {
  const view = await mount(t, await row());
  await view.press("Authorize");
  await view.server({ allowed: true, decided: true });
  assert.ok(view.popup() === null);
  assert.deepEqual(view.writes, []);
});

test("a change that arrives during the first read isn't lost to its older answer", async (t) => {
  let answer = () => {};
  const view = await mount(t, await row(), { slow: new Promise<void>((resolve) => { answer = resolve; }) });
  await view.server({ allowed: true, decided: true });
  await act(async () => { answer(); });
  await act(async () => {});
  assert.match(view.page(), /On.*All bots can sign in to home-server as alex/);
});

test("a choice that couldn't be saved says so and stays open", async (t) => {
  const view = await mount(t, await row(), { fails: true });
  await view.press("Authorize");
  await view.press("Allow all bots");
  assert.match(view.popup()!.querySelector("[role=alert]")!.textContent ?? "", /Couldn’t reach the setting/);
  assert.ok(!view.button("Allow all bots")!.disabled);
  assert.match(view.page(), /Not set up/);
});

test("Home names who waits and links to the viewer's own message, until an admin decides", async (t) => {
  const Home = await home();
  const view = await mount(t, <Home />, { asked: true, requests: [asks("jo", "casey", "t1", "TASK-9"), asks("jo", "casey", "t2", "TASK-10", null), asks("kit", "robin", "t3")] });
  assert.match(view.page(), /Jo and Kit need access to home-server as alex.*TASK-9.*TASK-10.*Kit/);
  assert.deepEqual(view.links(), ["/chat/jo?message=m-t1&part=computer-access"], "no link without a message to open");
  await view.press("Authorize");
  await view.press("Keep off");
  assert.deepEqual(view.writes, [{ allowed: false }]);
  assert.equal(view.page(), "");
});

test("Home shows someone who isn't an admin only what they were asked, and lets them put it off", async (t) => {
  const Home = await home();
  const view = await mount(t, <Home />, { canManage: false, requests: [asks("jo", "casey", "t1", "TASK-9"), asks("kit", "robin", "t3")] });
  assert.match(view.page(), /Jo needs access\. Only an admin can give bots access.*TASK-9/);
  assert.doesNotMatch(view.page(), /Kit/);
  assert.deepEqual(view.buttons(), ["Not now"]);
  await view.press("Not now");
  assert.deepEqual(view.writes, [{ turnId: "t1" }]);
  assert.equal(view.page(), "", "a new install's choice is the admin's, not theirs");
});
