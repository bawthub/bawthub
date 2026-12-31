// The main menu, mounted: one section lit for the page on screen, links that go where they say,
// all on the default menu, because the saved layout can't be loaded here.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock } from "node:test";
import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";

let busy = new Set<string>();
const call: { isInCall: boolean; callBot: string | null } = { isInCall: false, callBot: null };
mock.module("./chat/stream/useStreamingBotIds", { namedExports: { useStreamingBotIds: () => busy } });
mock.module("./VoiceCallContext", { namedExports: { useVoiceCall: () => call, useOptionalVoiceCall: () => call } });
// The bar's other tenants have their own tests.
const nothing = () => null;
for (const path of [
  "./NotificationCenterControl", "./notifications/ApprovalCountChip", "./providers/ProviderHealthIndicator",
  "./(app)/FloatingBotList", "./spotlight/SpotlightTrigger",
]) mock.module(path, { defaultExport: nothing });
mock.module("./chat/CallTopBarPill", { namedExports: { CallTopBarPill: nothing, CallTopBarWords: nothing } });

let AppMainNav: typeof import("./AppMainNav").default;
before(async () => {
  class Observer { observe() {} unobserve() {} disconnect() {} }
  Object.assign(globalThis, {
    ResizeObserver: Observer, IntersectionObserver: Observer, MutationObserver: win.MutationObserver,
    CustomEvent: win.CustomEvent, Event: win.Event, Node: win.Node, Element: win.Element,
    sessionStorage: win.sessionStorage, getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  });
  ({ default: AppMainNav } = await import("./AppMainNav"));
});

let root: Root;
let host: HTMLElement;
let client: QueryClient;
let fetchMock: { mock: { restore(): void } };
let path = "";
function Where() {
  const { pathname } = useLocation();
  useEffect(() => { path = pathname; }, [pathname]);
  return null;
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
async function openAt(at: string) {
  await act(async () => root.render(
    <QueryClientProvider client={client}><MemoryRouter initialEntries={[at]}><AppMainNav /><Where /></MemoryRouter></QueryClientProvider>));
  await settle();
}
const links = () => [...host.querySelectorAll<HTMLAnchorElement>("a[data-active]")];
const lit = () => links().filter((a) => a.dataset.active === "true").map((a) => a.getAttribute("aria-label"));
const link = (label: string) => {
  const found = links().find((a) => a.getAttribute("aria-label")?.startsWith(label));
  assert.ok(found, `no ${label} link among ${links().map((a) => a.getAttribute("aria-label")).join(", ")}`);
  return found;
};
const click = async (label: string) => {
  await act(async () => { link(label).dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }) as unknown as Event); });
  await settle();
};

beforeEach(() => {
  busy = new Set();
  fetchMock = mock.method(globalThis, "fetch", async (input: string) => {
    if (input === "/api/preferences/navigation") return new Response("bad gateway", { status: 502 });
    if (input === "/api/chat/bots") return Response.json({ data: ["alpha", "beta", "gamma"].map((slug) => ({ slug, name: slug, tags: [] })) });
    if (input === "/api/repos/tracked") return Response.json({ repos: [] });
    return Response.json({ data: [], count: 3, at: 1, total: 3 });
  });
  notifyManager.setScheduler(queueMicrotask);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1, gcTime: Infinity } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  fetchMock.mock.restore();
});

test("the section for the page on screen is the only one lit, and it follows a click", async () => {
  await openAt("/chat/alpha");
  assert.deepEqual(lit(), ["Chat"]);
  await click("Tasks");
  assert.match(path, /^\/tasks/);
  assert.deepEqual(lit(), ["Tasks"]);
  await click("Chat");
  assert.match(path, /^\/chat/);
  assert.deepEqual(lit(), ["Chat"]);
});

test("a section menu opens on hover, but not over a dialog that opened first", async () => {
  const { pushOverlayEscape } = await import("@/lib/ui/overlayStack");
  await openAt("/chat/alpha");
  const panels = () => document.querySelectorAll(".app-top-nav-capsule-glass.z-popup").length;
  const hover = async (type: "pointerover" | "pointerout") => {
    await act(async () => {
      link("Tasks").dispatchEvent(new win.PointerEvent(type, { bubbles: true, pointerType: "mouse" }) as unknown as Event);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
  };
  const closeDialog = pushOverlayEscape(window, () => {}, { modal: true });
  await hover("pointerover");
  assert.equal(panels(), 0);
  closeDialog();
  await hover("pointerout");
  await hover("pointerover");
  assert.equal(panels(), 1);
});

test("beside a pinned chat, the folded menu leaves the screen instead of landing on that chat", async () => {
  await openAt("/chat/alpha");
  const nav = host.querySelector<HTMLElement>("[data-app-primary-nav]")!;
  assert.match(nav.style.left, /--workspace-route-pane-left/);
  await act(async () => host.querySelector<HTMLElement>('[aria-label="Hide navigation"]')!.click());
  assert.match(nav.style.left, /^-\d+px$/);
});

test("in a chat, Chat goes round the bots that are working; from another page it just returns to chat", async () => {
  busy = new Set(["beta", "gamma"]);
  await openAt("/chat/alpha");
  assert.equal(link("Chat").getAttribute("aria-label"), "Chat, 2 bots in turn");
  const visited: string[] = [];
  for (let i = 0; i < 3; i++) { await click("Chat"); visited.push(path); }
  assert.deepEqual(visited, ["/chat/beta", "/chat/gamma", "/chat/beta"]);

  await click("Tasks");
  const chatHref = link("Chat").getAttribute("href");
  await click("Chat");
  assert.equal(path, chatHref);
});

test("on the avatar page during a call, Switch bot asks the call to move and still names its bot", async () => {
  const { useVoiceCallControls } = await import("./voiceCallControls");
  const asked: string[] = [];
  Object.assign(call, { isInCall: true, callBot: "alpha" });
  useVoiceCallControls.setState({ controls: { inCall: true, callBot: "alpha", switchBot: (bot: string) => { asked.push(bot); } } as never });
  const press = async (find: (el: HTMLElement) => boolean) => {
    const el = [...document.querySelectorAll<HTMLElement>("[data-menu-item], button")].find(find);
    assert.ok(el);
    await act(async () => el.click());
  };
  const switcher = () => press((el) => /Switch bot/.test(`${el.textContent} ${el.getAttribute("aria-label")}`));
  const named = () => document.querySelector('[aria-label="Switch bot"] [aria-current="true"]')?.textContent;
  try {
    await openAt("/avatar/alpha");
    await act(async () => {
      link("Chat").dispatchEvent(new win.PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }) as unknown as Event);
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await switcher();
    await press((el) => !!el.closest('[aria-label="Switch bot"]') && /beta/.test(el.textContent ?? ""));
    assert.deepEqual([asked, path], [["beta"], "/avatar/alpha"]);
    await switcher();
    assert.match(named() ?? "", /alpha/);
  } finally {
    Object.assign(call, { isInCall: false, callBot: null });
    useVoiceCallControls.setState({ controls: null });
  }
});
