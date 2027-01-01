import assert from "node:assert/strict";
import test, { before, mock, type TestContext } from "node:test";
import React, { act, useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, useNavigate } from "react-router-dom";
import { Window } from "happy-dom";

/**
 * TASK-4290: the browser's Back closes what is open over a Playground item
 * one layer at a time, then the item, as Escape does.
 */
const win = new Window({ url: "http://localhost/home" });
for (const [name, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, localStorage: win.localStorage,
  HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, CustomEvent: win.CustomEvent,
  ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver, DOMParser: win.DOMParser,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
})) Object.defineProperty(globalThis, name, { configurable: true, value });
// A phone's width, so the toolbar folds tools into More, and a description longer than its three lines.
Object.defineProperties(win.HTMLElement.prototype, {
  clientWidth: { configurable: true, get: () => 390 },
  clientHeight: { configurable: true, get: () => 60 },
  scrollHeight: { configurable: true, get: () => 200 },
});

const bot = { slug: "examplebot", name: "Example", avatar: "🤖", color: "sky", tags: [] };
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [bot] }), isAgentBot: () => false } });
mock.module("@/app/chat/stream/chatStreamActions", { namedExports: { useChatStreamActions: () => ({}) } });
// Its own content is not under test; it registers as the real one does on a computer.
mock.module("@/app/chat/quickReply/QuickBotChat", { namedExports: { QuickBotChat: function Quick({ onClose }: { onClose: () => void }) {
  useOverlayEscape(true, onClose);
  useBackClosesViewer();
  return <div data-quick-reply="" />;
} } });
let sent: string[] = [];
let sending: Promise<{ ok: boolean; message?: string }>;
mock.module("@/app/chat/directMessage/sendDirectMessage", { namedExports: {
  sendDirectMessage: ({ body }: { body: string }) => { sent.push(body); return sending; },
} });
let useApprovals: typeof import("./approveArtifact").useApprovals;
let setComment: typeof import("./approveArtifact").setComment;
let Viewer: typeof import("./PlaygroundViewer").PlaygroundViewer;
mock.module("@/lib/lazyImport", { defaultExport: () => function Loaded(props: React.ComponentProps<typeof Viewer>) { return <Viewer {...props} />; } });

const ID = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
let useOverlayEscape: typeof import("@/lib/ui/useOverlayEscape").useOverlayEscape;
let Host: typeof import("@/app/chat/ArtifactPopupHost").default;
let Guards: typeof import("@/lib/navigationGuard").NavigationGuards;
let useBackClosesViewer: typeof import("@/lib/navigationGuard").useBackClosesViewer;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ useOverlayEscape } = await import("@/lib/ui/useOverlayEscape"));
  ({ PlaygroundViewer: Viewer } = await import("./PlaygroundViewer"));
  ({ useApprovals, setComment } = await import("./approveArtifact"));
  Host = (await import("@/app/chat/ArtifactPopupHost")).default;
  ({ NavigationGuards: Guards, useBackClosesViewer } = await import("@/lib/navigationGuard"));
  ({ createRoot } = await import("react-dom/client"));
});

const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const press = async (el: Element | null | undefined) => { assert.ok(el); await act(async () => (el as HTMLElement).click()); await settle(); };
const back = async () => { await act(async () => window.history.back()); await settle(); };
const at = () => window.location.pathname + window.location.search;
const viewer = () => q("[data-testid='playground-viewer']");
const named = (label: RegExp) => [...document.querySelectorAll("button")].find((b) => label.test(b.getAttribute("aria-label") ?? b.textContent ?? ""));

let go: ReturnType<typeof useNavigate>;
function Page() {
  const navigate = useNavigate();
  useEffect(() => { go = navigate; });
  return null;
}

/** Requests that fail: a piece of the address of each. */
const failing = new Set<string>();

async function openItem(t: TestContext, recorded = true, kind = "text") {
  t.after(() => failing.clear());
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if ([...failing].some((part) => url.includes(part))) return new Response(null, { status: 503 });
    if (url.endsWith("/approve")) return new Response(null, { status: recorded ? 200 : 503 });
    const artifact = { id: ID, title: "Plan", note: "What this is for. ".repeat(40), sender_bot_id: bot.slug, kind,
      status: "opened", revision: 2, size_bytes: 10, created_at: "2026-11-11T00:00:00Z", updated_at: "2026-11-11T00:00:00Z" };
    if (url.includes("/open")) return Response.json({ artifact, content_path: "/x" });
    if (url.endsWith("/saved")) return Response.json({ version: 0, data: {} });
    if (url.includes(ID)) return Response.json({ artifact, versions: [], ...artifact });
    return url === "/x" ? new Response("text") : Response.json({ items: [], unread: 0, senders: [], matching_ids: [], data: [], bots: [] });
  });
  await act(async () => window.history.pushState(null, "", "/home"));
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(
    <QueryClientProvider client={client}><BrowserRouter><Guards><Page /><Host /></Guards></BrowserRouter></QueryClientProvider>));
  t.after(async () => { await act(async () => root.unmount()); host.remove(); client.clear(); });
  await act(async () => { void go(`/home?pgItem=${ID}`, { state: { artifactPopup: { beside: false } } }); });
  await settle();
  assert.ok(viewer());
}

const VERSIONS = "[data-testid='playground-version-menu']";
const versions = () => named(/^Version history/);
const layers: [string, () => HTMLElement | undefined, string][] = [
  ["the menu", () => named(/^More/), "[role='menu']"],
  ["the versions", versions, VERSIONS],
  ["the description", () => named(/^Read all/), "[data-testid='playground-note-sheet']"],
  ["quick reply", () => named(/^Quick reply/), "[data-quick-reply]"],
  ["approve", () => named(/^Approve version/), "[data-testid='playground-approve-popup']"],
];
for (const [name, button, shown] of layers) {
  test(`one Back closes ${name}, the next closes the item`, async (t) => {
    await openItem(t);
    for (let round = 0; round < 2; round++) {
      await press(button());
      assert.ok(q(shown), `${name} opened`);
      await back();
      assert.ok(!q(shown));
      assert.ok(viewer(), "the item stays");
      assert.equal(at(), `/home?pgItem=${ID}`);
    }
    await back();
    assert.ok(!viewer());
    assert.equal(at(), "/home");
  });
}

test("full screen with a menu over it takes one Back each, and Close still leaves at once", async (t) => {
  await openItem(t);
  await press(named(/^Full screen/));
  await press(versions());
  assert.ok(q(VERSIONS));
  await back();
  assert.ok(!q(VERSIONS));
  assert.ok(named(/^(Exit|Leave) full screen/i));
  await back();
  assert.ok(named(/^Full screen/));
  assert.ok(viewer());
  await press(versions());
  await press(named(/^Close/));
  assert.ok(!viewer());
  assert.equal(at(), "/home");
});

const APPROVE = "[data-testid='playground-approve-popup']";
/** Opens the item, writes a comment and presses Approve; `reply` ends the send. */
async function approve(t: TestContext, { recorded = true, full = false } = {}) {
  let reply!: (result: { ok: boolean; message?: string }) => void;
  sent = [];
  sending = new Promise((resolve) => { reply = resolve; });
  useApprovals.setState({ steps: {}, comments: {} });
  await openItem(t, recorded);
  if (full) await press(named(/^Full screen/));
  await press(named(/^Approve version/));
  await act(async () => setComment(`${ID}:2`, "Option B"));
  await press(q(`${APPROVE} button`));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Option B/);
  return async (result: { ok: boolean; message?: string }) => { await act(async () => reply(result)); await settle(); };
}

for (const [name, options] of [["", {}], [" from full screen", { full: true }], [", also when saving it fails", { recorded: false }]] as const) {
  test(`a sent approval closes the item${name}, and Back does not bring it back`, async (t) => {
    await act(async () => window.history.pushState(null, "", "/before"));
    const finish = await approve(t, options);
    assert.ok(viewer(), "open until it is sent");
    await finish({ ok: true });
    assert.ok(!q(APPROVE));
    assert.ok(!viewer());
    assert.equal(at(), "/home");
    assert.equal(useApprovals.getState().steps[`${ID}:2`], options && "recorded" in options ? "sent" : "approved");
    await back();
    assert.ok(!viewer());
    assert.equal(at(), "/before");
  });
}

test("an approval that was not sent leaves the item and the comment", async (t) => {
  const finish = await approve(t);
  await finish({ ok: false, message: "Offline" });
  assert.ok(viewer());
  assert.equal((q(`${APPROVE} textarea`) as HTMLTextAreaElement).value, "Option B");
});

test("an item opened while the approval was sending stays open", async (t) => {
  const finish = await approve(t);
  const other = `${ID.slice(0, -1)}1`;
  await act(async () => { void go(`/home?pgItem=${other}`, { replace: true }); });
  await settle();
  await finish({ ok: true });
  assert.ok(viewer());
  assert.equal(at(), `/home?pgItem=${other}`);
});

test("text that didn't load can be tried again", async (t) => {
  failing.add("/x");
  await openItem(t);
  assert.match(viewer()!.textContent ?? "", /Couldn't load it/);
  failing.clear();
  await press(named(/^Retry/));
  assert.equal(viewer()!.querySelector("pre")?.textContent, "text");
  assert.ok(!named(/^Retry/));
});

test("a Playground page can submit forms, print and download without sharing the app's origin", async (t) => {
  await openItem(t, true, "html");
  const frame = viewer()!.querySelector("iframe[srcdoc]");
  assert.deepEqual(frame?.getAttribute("sandbox")?.split(/\s+/).sort(), ["allow-downloads", "allow-forms", "allow-modals", "allow-scripts"]);
});

test("a web page that didn't load says so where it can be seen", async (t) => {
  failing.add("/x");
  await openItem(t, true, "html");
  const alert = viewer()!.querySelector("[role='alert']");
  assert.match(alert?.textContent ?? "", /Couldn't load it/);
  assert.ok(!alert!.closest(".opacity-0"), "not hidden with the page that never came");
});

for (const [kind, tag] of [["image", "img[alt='Plan']"], ["video", "video"], ["audio", "audio"]] as const) {
  test(`${kind} that didn't load says so and can be tried again`, async (t) => {
    await openItem(t, true, kind);
    const media = viewer()!.querySelector(tag);
    assert.ok(media);
    await act(async () => { media.dispatchEvent(new win.Event("error") as unknown as Event); });
    assert.ok(!viewer()!.querySelector(tag));
    assert.match(viewer()!.textContent ?? "", /Couldn't load it/);
    await press(named(/^Retry/));
    assert.ok(viewer()!.querySelector(tag));
  });
}

for (const [kind, tag] of [["pdf", "iframe[title='Plan']"], ["file", "a[download], a[href^='/x']"]] as const) {
  test(`a ${kind} the server refuses says so and can be tried again`, async (t) => {
    failing.add("/x");
    await openItem(t, true, kind);
    assert.ok(!viewer()!.querySelector(tag));
    assert.match(viewer()!.textContent ?? "", /Couldn't load it/);
    await press(named(/^Retry/));
    assert.match(viewer()!.textContent ?? "", /Couldn't load it/);
    failing.clear();
    await press(named(/^Retry/));
    assert.ok(viewer()!.querySelector(tag));
    assert.ok(!named(/^Retry/));
  });
}

test("a version list that didn't load can be tried again", async (t) => {
  failing.add("/versions");
  await openItem(t);
  await press(versions());
  assert.match(q(VERSIONS)!.textContent ?? "", /Couldn't load earlier versions/);
  failing.clear();
  await press(named(/^Retry/));
  assert.ok(q(VERSIONS), "the menu stays open");
  assert.doesNotMatch(q(VERSIONS)!.textContent ?? "", /Couldn't load/);
});

test("a link followed with a menu open is not held back", async (t) => {
  await openItem(t);
  await press(versions());
  await act(async () => { void go("/ops"); });
  await settle();
  assert.equal(at(), "/ops");
  assert.ok(!viewer());
});
