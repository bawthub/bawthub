import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Mount the actual shell, not a copy of its viewport math. Replace unrelated
// app/network furniture only; the child models chat's normal-flow flex stack.
const win = new Window({ url: "http://localhost/chat" });
const frames = new Map<number, FrameRequestCallback>(); let nextFrame = 0;
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  getComputedStyle: { configurable: true, value: win.getComputedStyle.bind(win) },
  navigator: { configurable: true, value: win.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  requestAnimationFrame: { configurable: true, value: (fn: FrameRequestCallback) => { frames.set(++nextFrame, fn); return nextFrame; } },
  cancelAnimationFrame: { configurable: true, value: (id: number) => frames.delete(id) },
});
const Wrapper = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
for (const path of ["../AppMainNav", "../system/SystemStatusBanners", "../AppPreferencesSync", "../PageTitle", "../AppEventStream", "../PerformanceOverlay", "../ClientConsoleBoot", "../DebugLogPanel", "../spotlight/SpotlightHost","../tasks/GlobalTaskModal", "../chat/ArtifactPopupHost", "../chat/ChatHosts", "../notifications/PendingApprovalsSync", "../NavigationShortcutDispatcher", "../appActions/AppActionHost", "../chat/AutopilotNavigator", "../nativeShell/NativeShellBridge", "../chat/PreCallHost"]) mock.module(path, { defaultExport: () => null });
// Real lazy loading, but the browser never goes idle, so nothing preloads.
Object.assign(win, { requestIdleCallback: () => 0 });
mock.module("@/lib/routing", { namedExports: { usePathname: () => "/chat" } });
mock.module("@/lib/preferences", { namedExports: { PreferencesProvider: Wrapper } });
mock.module("@/lib/dismissStartupSplash", { namedExports: { dismissStartupSplash: () => {} } });
mock.module("../VoiceCallContext", { namedExports: { VoiceCallProvider: Wrapper, useVoiceCall: () => ({ isInCall: false }) } });
mock.module("../chat/stream/ChatStreamContext", { namedExports: { ChatStreamProvider: Wrapper } });
mock.module("../spotlight/SpotlightContext", { namedExports: { SpotlightProvider: Wrapper } });
mock.module("../notifications/NotificationHost", { defaultExport: () => null });
mock.module("../avatar/SwitchRefusedToast", { defaultExport: () => null });
mock.module("../chat/WorkspaceSplitLayout", { defaultExport: Wrapper });
mock.module("../useChatFollowsCall", { namedExports: { useChatFollowsCall: () => {} } });
mock.module("./(fullscreen)/_botShell/useBotRouteState", { namedExports: { useBotRouteState: () => "valid" } });
let Layout: typeof import("./AppLayoutClient").default, createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  const { default: Real } = await import("./AppLayoutClient");
  // The shell reads the app query client (live bot-color sync), as in the real app.
  const client = new QueryClient();
  Layout = ((props: React.ComponentProps<typeof Real>) => <QueryClientProvider client={client}><Real {...props} /></QueryClientProvider>) as typeof Real;
  ({ createRoot } = await import("react-dom/client"));
});
const flush = async () => act(async () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn(0); } });

test("shell hands off static recovery only once its DOM has committed", async () => {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const splash = document.createElement("div"); splash.id = "app-splash"; document.body.append(splash);
  let shellCommitted = false;
  Object.defineProperty(win, "__bawtStartup", { configurable: true, value: {
    ready() { shellCommitted = !!host.querySelector(".app-page-background"); splash.remove(); },
  } });
  try {
    assert.equal(splash.isConnected, true);
    await act(async () => root.render(<Layout><p role="status">Loading page…</p></Layout>));
    assert.equal(shellCommitted, true);
    assert.equal(splash.isConnected, false);
    assert.equal(host.querySelector('[role="status"]')?.textContent, "Loading page…");
  } finally {
    await act(async () => root.unmount()); host.remove(); splash.remove();
    Reflect.deleteProperty(win, "__bawtStartup");
  }
});
for (const geometry of [
  { height: 812, offsetTop: 0, scale: 1, name: "no inset" },
  { height: 768, offsetTop: 0, scale: 1, name: "44px accessory-sized inset" },
  { height: 712, offsetTop: 0, scale: 1, name: "exact 100px inset" },
  { height: 711, offsetTop: 0, scale: 1, name: "101px inset" },
  { height: 492, offsetTop: 0, scale: 1, name: "software-keyboard-sized inset" },
  { height: 752, offsetTop: 16, scale: 1, name: "offset top plus small inset" },
  { height: 600, offsetTop: 24, scale: 1.25, name: "zoomed visual viewport" },
]) {
  for (const focused of [false, true]) test(`${geometry.name}, focused=${focused}: shell uses reported viewport without keyboard inference`, async () => {
    const vv = Object.assign(new win.EventTarget(), geometry);
    Object.defineProperty(win, "visualViewport", { configurable: true, value: vv });
    const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
    try {
      await act(async () => root.render(<Layout><textarea defaultValue="unchanged draft" /></Layout>));
      const shell = host.querySelector<HTMLElement>(".app-page-background")!;
      const input = host.querySelector("textarea")!; if (focused) input.focus();
      assert.equal(shell.style.height, `${geometry.height}px`); assert.equal(shell.style.top, `${geometry.offsetTop}px`);
      vv.height -= 12; vv.offsetTop += 3;
      vv.dispatchEvent(new win.Event("resize")); vv.dispatchEvent(new win.Event("scroll"));
      assert.equal(frames.size, 1, "resize/scroll coalesce to one writer");
      await flush();
      assert.equal(shell.style.height, `${vv.height}px`); assert.equal(shell.style.top, `${vv.offsetTop}px`);
      const slide = () => document.documentElement.style.getPropertyValue("--shell-top");
      assert.equal(slide(), shell.style.top, "an opened card's header and the reasoning drawer read the slide");
      assert.equal(input.value, "unchanged draft"); assert.equal(document.activeElement === input, focused);
      vv.offsetTop += 8; vv.dispatchEvent(new win.Event("scroll")); await flush(); assert.equal(shell.style.top, `${vv.offsetTop}px`, "scroll-only offset applies next frame");
      vv.dispatchEvent(new win.Event("resize")); await act(async () => root.unmount()); assert.equal(frames.size, 0, "pending frame canceled on unmount");
      assert.equal(slide(), "", "the slide goes with the shell");
      vv.dispatchEvent(new win.Event("scroll")); assert.equal(frames.size, 0, "listener removed");
    } finally { await act(async () => root.unmount()); host.remove(); }
  });
}
test("missing visualViewport keeps dynamic-viewport fallback", async () => {
  Object.defineProperty(win, "visualViewport", { configurable: true, value: null });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    // HappyDOM's CSS parser drops dvh units; verify the production fallback in
    // actual React output, and retain mounted no-viewport behavior assertions.
    assert.match(renderToStaticMarkup(<Layout><textarea /></Layout>), /height:100dvh;top:0/);
    await act(async () => root.render(<Layout><textarea /></Layout>));
    assert.equal(host.querySelector<HTMLElement>(".app-page-background")!.style.top, "0px");
    assert.equal(frames.size, 0, "no viewport means no scheduled geometry writer");
  }
  finally { await act(async () => root.unmount()); host.remove(); }
});
test("focus change re-measures after a silent viewport change, settles, and cleans up", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const vv = Object.assign(new win.EventTarget(), { height: 812, offsetTop: 0, scale: 1 });
  Object.defineProperty(win, "visualViewport", { configurable: true, value: vv });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<Layout><textarea defaultValue="draft" /></Layout>));
    const shell = host.querySelector<HTMLElement>(".app-page-background")!;
    const input = host.querySelector("textarea")!;
    // Hardware-keyboard focus: the accessory bar appears mid-animation and the
    // browser reports the new geometry without firing any visualViewport event.
    input.focus(); await flush();
    assert.equal(shell.style.height, "812px", "nothing moved yet, nothing written");
    vv.height = 757; // 55px accessory-sized inset, no event
    t.mock.timers.tick(100); await flush();
    assert.equal(shell.style.height, "757px", "settle re-measure picks up silent change");
    t.mock.timers.tick(500); await flush();
    assert.equal(shell.style.height, "757px");
    assert.equal(input.value, "draft"); assert.ok(document.activeElement === input, "focus untouched");
    // Blur also settles back without an event.
    input.blur(); vv.height = 812;
    t.mock.timers.tick(600); await flush();
    assert.equal(shell.style.height, "812px");
    // window resize alone (layout viewport change) re-measures.
    vv.height = 700; win.dispatchEvent(new win.Event("resize")); await flush();
    assert.equal(shell.style.height, "700px");
    // Pending settle timers are cleared on unmount.
    input.focus(); await act(async () => root.unmount());
    vv.height = 500; t.mock.timers.tick(600);
    assert.equal(frames.size, 0, "no frame scheduled after unmount");
    win.dispatchEvent(new win.Event("resize")); win.document.dispatchEvent(new win.Event("focusin"));
    assert.equal(frames.size, 0, "window/focus listeners removed");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

// TASK-1951: iOS floats the hardware-keyboard accessory bar over the page
// without reporting it in visualViewport. The shell keeps a bounded clearance
// only once focus has settled on a touch-only device with no software keyboard.
async function mountAccessoryFixture(t: import("node:test").TestContext, opts: { touchOnly: boolean; reported?: number; userAgent?: string }) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  Object.defineProperty(win.navigator, "userAgent", { configurable: true, value: opts.userAgent ?? IPHONE_UA });
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 812 });
  Object.defineProperty(win, "innerWidth", { configurable: true, value: 375 });
  Object.defineProperty(win, "matchMedia", { configurable: true, value: (q: string) => ({ matches: opts.touchOnly && q === "(hover: none) and (pointer: coarse)", media: q }) });
  const vv = Object.assign(new win.EventTarget(), { height: 812, offsetTop: 0, scale: 1 });
  Object.defineProperty(win, "visualViewport", { configurable: true, value: vv });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  await act(async () => root.render(<Layout><textarea defaultValue="draft" /><input type="text" /><button type="button">b</button></Layout>));
  const shell = host.querySelector<HTMLElement>(".app-page-background")!;
  const [textarea, input, button] = [host.querySelector("textarea")!, host.querySelector("input")!, host.querySelector("button")!];
  const settle = async () => { t.mock.timers.tick(600); await flush(); };
  const cleanup = async () => { await act(async () => root.unmount()); host.remove(); delete (win.navigator as unknown as { userAgent?: string }).userAgent; Object.defineProperty(win, "matchMedia", { configurable: true, value: undefined }); Object.defineProperty(win, "innerHeight", { configurable: true, value: 812 }); Object.defineProperty(win, "innerWidth", { configurable: true, value: 375 }); };
  // Software keyboard: overlays-content shrinks only the visual viewport;
  // resizes-content (frontend/index.html) shrinks the layout viewport too.
  const keyboard = async (height: number, mode: "overlay" | "resize") => {
    if (mode === "resize") Object.defineProperty(win, "innerHeight", { configurable: true, value: height });
    f.vv.height = height; f.vv.dispatchEvent(new win.Event("resize")); win.dispatchEvent(new win.Event("resize")); await flush();
  };
  const f = { vv, shell, textarea, input, button, settle, cleanup, keyboard };
  return f;
}

test("hardware keyboard with an unreported accessory bar keeps 64px clear after focus settles", async (t) => {
  const f = await mountAccessoryFixture(t, { touchOnly: true });
  try {
    f.textarea.focus(); await flush();
    assert.equal(f.shell.style.height, "812px", "no reserve before the focus animation settles");
    t.mock.timers.tick(300); await flush();
    assert.equal(f.shell.style.height, "812px");
    await f.settle();
    assert.equal(f.shell.style.height, "748px", "reserve applied at the final settle");
    // The bar's next/previous moves focus between fields without a jump.
    f.input.focus(); await flush();
    assert.equal(f.shell.style.height, "748px", "moving between fields stays reserved");
    await f.settle();
    assert.equal(f.shell.style.height, "748px");
    // Focusing a non-editable control or blurring releases it on the next frame.
    f.button.focus(); await flush();
    assert.equal(f.shell.style.height, "812px", "non-editable focus releases the reserve");
    f.textarea.focus(); await flush();
    assert.equal(f.shell.style.height, "812px", "a fresh focus waits for the settle again");
    await f.settle();
    assert.equal(f.shell.style.height, "748px");
    f.textarea.blur(); await flush();
    assert.equal(f.shell.style.height, "812px", "blur restores full height");
    assert.equal(f.textarea.value, "draft");
  } finally { await f.cleanup(); }
});

test("an accessory bar iOS does report only gets the unreported remainder", async (t) => {
  const f = await mountAccessoryFixture(t, { touchOnly: true });
  try {
    f.textarea.focus(); f.vv.height = 757; // 55px reported, no event
    await f.settle();
    assert.equal(f.shell.style.height, "748px", "757 reported minus the 9px remainder");
  } finally { await f.cleanup(); }
});

test("software keyboard never arms the reserve, including after it is hidden with focus kept", async (t) => {
  const f = await mountAccessoryFixture(t, { touchOnly: true });
  try {
    f.textarea.focus(); await flush();
    t.mock.timers.tick(100); f.vv.height = 492; f.vv.dispatchEvent(new win.Event("resize")); await flush();
    assert.equal(f.shell.style.height, "492px");
    await f.settle();
    assert.equal(f.shell.style.height, "492px", "software keyboard height is used as reported");
    f.vv.height = 812; f.vv.dispatchEvent(new win.Event("resize")); await flush();
    assert.equal(f.shell.style.height, "812px", "keyboard hidden while focused: no reserve");
  } finally { await f.cleanup(); }
});

test("Android resizes-content keyboard (both heights shrink, inset 0) never arms the reserve", async (t) => {
  const f = await mountAccessoryFixture(t, { touchOnly: true });
  try {
    f.textarea.focus(); await flush();
    t.mock.timers.tick(100); await f.keyboard(492, "resize");
    assert.equal(f.shell.style.height, "492px");
    await f.settle();
    assert.equal(f.shell.style.height, "492px", "no 64px added above the software keyboard");
  } finally { await f.cleanup(); }
});

test("blur and refocus before software-keyboard dismissal preserve the unoccluded baseline", async (t) => {
  for (const mode of ["overlay", "resize"] as const) await t.test(mode, async (t) => {
    const f = await mountAccessoryFixture(t, { touchOnly: true });
    try {
      f.textarea.focus(); await flush();
      await f.keyboard(492, mode);
      // Unlike a synchronous field move, touch Send can leave a real unfocused
      // frame before keyboard dismissal. Refocus may cancel that dismissal.
      f.textarea.blur(); await flush();
      assert.equal(f.shell.style.height, "492px", `${mode}: blur does not add clearance`);
      await f.settle();
      f.input.focus(); await f.settle();
      assert.equal(f.shell.style.height, "492px", `${mode}: still-open keyboard never arms`);
      await f.keyboard(812, mode);
      assert.equal(f.shell.style.height, "812px", `${mode}: evidence lasts through refocus`);
      // Once dismissal is actually observed while unfocused, a new hardware
      // keyboard focus can reserve space again.
      await f.keyboard(492, mode);
      f.input.blur(); await flush();
      await f.keyboard(812, mode);
      f.textarea.focus(); await f.settle();
      assert.equal(f.shell.style.height, "748px", `${mode}: observed dismissal releases the latch`);
    } finally { await f.cleanup(); }
  });
});

test("unfocused layout changes refresh the baseline before hardware-keyboard focus", async (t) => {
  for (const scenario of [
    { name: "rotation", priorKeyboard: false, width: 812 },
    { name: "height-only resize without a keyboard episode", priorKeyboard: false, width: 375 },
    { name: "rotation during keyboard dismissal", priorKeyboard: true, width: 812 },
  ]) await t.test(scenario.name, async (t) => {
    const f = await mountAccessoryFixture(t, { touchOnly: true });
    try {
      if (scenario.priorKeyboard) {
        f.textarea.focus(); await flush();
        await f.keyboard(492, "resize");
        f.textarea.blur(); await flush();
      }
      Object.defineProperty(win, "innerWidth", { configurable: true, value: scenario.width });
      // Real layout geometry, not a software keyboard: a width change also
      // invalidates previously latched keyboard evidence during dismissal.
      await f.keyboard(375, "resize");
      await f.settle();
      assert.equal(f.shell.style.height, "375px", "unfocused shell uses the new layout");
      f.textarea.focus(); await f.settle();
      assert.equal(f.shell.style.height, "311px", "hardware accessory clearance uses the new baseline");
    } finally { await f.cleanup(); }
  });
});

test("a software keyboard that closes before the final settle keeps the episode unarmed", async (t) => {
  for (const mode of ["overlay", "resize"] as const) await t.test(mode, async (t) => {
    const f = await mountAccessoryFixture(t, { touchOnly: true });
    try {
      f.textarea.focus(); await flush();
      t.mock.timers.tick(100); await f.keyboard(492, mode);
      t.mock.timers.tick(200); await f.keyboard(812, mode);
      t.mock.timers.tick(300); await flush();
      assert.equal(f.shell.style.height, "812px", `${mode}: early dismissal does not arm`);
      f.input.focus(); await f.settle();
      assert.equal(f.shell.style.height, "812px", `${mode}: moving fields keeps the evidence`);
      // A real blur starts a fresh episode.
      f.input.blur(); await flush();
      f.textarea.focus(); await f.settle();
      assert.equal(f.shell.style.height, "748px", `${mode}: new episode with no keyboard arms`);
    } finally { await f.cleanup(); }
  });
});

test("a software keyboard appearing after arming disarms for the rest of the episode", async (t) => {
  for (const mode of ["overlay", "resize"] as const) await t.test(mode, async (t) => {
    const f = await mountAccessoryFixture(t, { touchOnly: true });
    try {
      f.textarea.focus(); await f.settle();
      assert.equal(f.shell.style.height, "748px");
      await f.keyboard(492, mode);
      assert.equal(f.shell.style.height, "492px", `${mode}: keyboard height used as reported`);
      await f.keyboard(812, mode);
      assert.equal(f.shell.style.height, "812px", `${mode}: reserve not reapplied after it closes`);
      f.input.focus(); await f.settle();
      assert.equal(f.shell.style.height, "812px", `${mode}: still unarmed across fields`);
    } finally { await f.cleanup(); }
  });
});

test("desktop or touch laptop (hover-capable pointer) never reserves", async (t) => {
  const f = await mountAccessoryFixture(t, { touchOnly: false });
  try {
    f.textarea.focus(); await f.settle();
    assert.equal(f.shell.style.height, "812px");
  } finally { await f.cleanup(); }
});

// TASK-4255: sideways above its keyboard, an iPhone's chat box gets one row.
const typingShort = () => document.documentElement.getAttribute("data-typing-short");
test("short typing layout is on only while something is written above a sideways keyboard", async (t) => {
  const f = await mountAccessoryFixture(t, { touchOnly: true });
  try {
    f.textarea.setAttribute("data-chat-composer", "");
    f.textarea.focus(); await f.keyboard(416, "overlay");
    assert.equal(typingShort(), null, "upright keyboard leaves enough room");
    await f.keyboard(110, "overlay");
    assert.equal(typingShort(), "chat");
    f.input.focus(); await flush();
    assert.equal(typingShort(), "page", "a field on a page folds the bars, not the composer");
    const pane = document.createElement("div"), popup = document.createElement("div"); pane.className = "chat-history-pane";
    pane.append(document.createElement("input")); f.shell.append(pane);
    popup.setAttribute("data-popup-panel", ""); popup.append(document.createElement("input")); document.body.append(popup);
    try {
      pane.querySelector("input")!.focus(); await flush();
      assert.equal(typingShort(), null, "a field inside the chat keeps the chat as it is");
      popup.querySelector("input")!.focus(); await flush();
      assert.equal(typingShort(), "popup");
    } finally { pane.remove(); popup.remove(); }
    f.textarea.focus(); await flush();
    assert.equal(typingShort(), "chat");
    f.textarea.blur(); await flush();
    assert.equal(typingShort(), null, "closing the keyboard brings the bars back");
    f.textarea.focus(); await flush();
    assert.equal(typingShort(), "chat");
  } finally { await f.cleanup(); }
  assert.equal(typingShort(), null, "cleared on unmount");
});

test("short typing layout stays off on Android and with a hover-capable pointer", async (t) => {
  for (const opts of [{ touchOnly: true, userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36" }, { touchOnly: false }]) await t.test(JSON.stringify(opts), async (t) => {
    const f = await mountAccessoryFixture(t, opts);
    try {
      f.textarea.setAttribute("data-chat-composer", "");
      f.textarea.focus(); await f.keyboard(110, "overlay");
      assert.equal(typingShort(), null);
    } finally { await f.cleanup(); }
  });
});

// TASK-4312: iOS scrolls the window to a field, then the shrinking shell undoes it.
test("a field the keyboard would cover is scrolled into view, once, and only on an iPhone", async (t) => {
  for (const userAgent of [undefined, "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36"]) await t.test(userAgent ?? "iPhone", async (t) => {
    const f = await mountAccessoryFixture(t, { touchOnly: true, ...(userAgent ? { userAgent } : {}) });
    const page = document.createElement("div"), field = document.createElement("input");
    page.style.overflowY = "auto"; page.append(field); f.shell.append(page);
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top }) as DOMRect;
    Object.defineProperties(page, { scrollHeight: { value: 2000 }, clientHeight: { value: 800 } });
    f.shell.getBoundingClientRect = () => rect(0, parseFloat(f.shell.style.height));
    page.getBoundingClientRect = () => rect(0, parseFloat(f.shell.style.height));
    field.getBoundingClientRect = () => rect(600 - page.scrollTop, 640 - page.scrollTop);
    try {
      field.focus(); await flush();
      assert.equal(page.scrollTop, 0, "already in view");
      await f.keyboard(416, "overlay");
      assert.equal(document.documentElement.hasAttribute("data-soft-keyboard"), !userAgent);
      if (userAgent) { assert.equal(page.scrollTop, 0); return; }
      const { top, bottom } = field.getBoundingClientRect();
      assert.ok(top >= 0 && bottom <= 416, `${top}-${bottom} is above the keyboard`);
      await f.settle(); page.scrollTop = 0; await f.settle();
      assert.equal(page.scrollTop, 0, "scrolling away from it is left alone");
    } finally { page.remove(); await f.cleanup(); }
  });
});

test("a page iOS slid up for the keyboard goes back on the avatar page, and only there", async (t) => {
  const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36";
  for (const { name, avatar, scale = 1, userAgent, back } of [
    { name: "avatar", avatar: true, back: true },
    { name: "chat", avatar: false, back: false },
    { name: "avatar, zoomed in", avatar: true, scale: 1.5, back: false },
    { name: "avatar on Android", avatar: true, userAgent: ANDROID, back: false },
  ]) await t.test(name, async (t) => {
    const f = await mountAccessoryFixture(t, { touchOnly: true, ...(userAgent ? { userAgent } : {}) });
    const scrolls: number[][] = [];
    const was = win.scrollTo;
    win.scrollTo = ((...to: number[]) => { scrolls.push(to); }) as unknown as typeof win.scrollTo;
    if (avatar) f.textarea.parentElement!.setAttribute("data-avatar-root", "");
    try {
      f.textarea.focus(); f.vv.offsetTop = 362; f.vv.scale = scale;
      await f.keyboard(416, "overlay");
      assert.equal(f.shell.style.height, "416px");
      assert.equal(f.shell.style.top, back ? "0px" : "362px");
      assert.deepEqual(scrolls.at(-1), back ? [0, 0] : undefined);
      if (back) assert.ok(document.documentElement.hasAttribute("data-soft-keyboard"));
    } finally { win.scrollTo = was; await f.cleanup(); }
  });
});
test("a tall field keeps the line that was tapped, and stays put while it is typed in", async (t) => {
  const f = await mountAccessoryFixture(t, { touchOnly: true });
  const page = document.createElement("div"), field = document.createElement("textarea");
  page.style.overflowY = "auto"; page.append(field); f.shell.append(page);
  const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top }) as DOMRect;
  Object.defineProperties(page, { scrollHeight: { value: 2000 }, clientHeight: { value: 800 } });
  f.shell.getBoundingClientRect = page.getBoundingClientRect = () => rect(0, parseFloat(f.shell.style.height));
  field.getBoundingClientRect = () => rect(100 - page.scrollTop, 700 - page.scrollTop);
  try {
    field.dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true, clientY: 600 }) as unknown as Event);
    field.focus(); await f.keyboard(416, "overlay");
    const line = 600 - page.scrollTop;
    assert.ok(line > 14 && line < 402, `the tapped line is at ${line}`);
    assert.ok(document.documentElement.hasAttribute("data-soft-keyboard"));
    field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
    const before = page.scrollTop;
    await f.keyboard(300, "overlay");
    assert.ok(page.scrollTop === before, "a taller keyboard mid-typing");
    page.dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true, clientY: 20 }) as unknown as Event);
    await f.keyboard(280, "overlay");
    assert.ok(page.scrollTop === before, "a touch beside the field");
    field.blur(); await f.keyboard(812, "overlay");
    assert.ok(!document.documentElement.hasAttribute("data-soft-keyboard"));
  } finally { page.remove(); await f.cleanup(); }
});

test("turning an iPhone brings the field back once its page has taken the new size", async (t) => {
  const f = await mountAccessoryFixture(t, { touchOnly: true });
  const page = document.createElement("div"), field = document.createElement("input");
  page.style.overflowY = "auto"; page.append(field); f.shell.append(page);
  const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top }) as DOMRect;
  // The page keeps its old height at first, so it cannot scroll far enough.
  let clientHeight = 400, scrolled = 0;
  Object.defineProperties(page, {
    scrollHeight: { value: 1000 }, clientHeight: { get: () => clientHeight },
    scrollTop: { get: () => scrolled, set: (v: number) => { scrolled = Math.max(0, Math.min(v, 1000 - clientHeight)); } },
  });
  f.shell.getBoundingClientRect = page.getBoundingClientRect = () => rect(0, 110);
  field.getBoundingClientRect = () => rect(680 - scrolled, 728 - scrolled);
  try {
    field.focus(); await f.keyboard(110, "overlay");
    assert.equal(scrolled, 600);
    clientHeight = 110;
    await f.settle();
    assert.equal(scrolled, 672, "the field is at the top, under the gap");
  } finally { page.remove(); await f.cleanup(); }
});

// TASK-2669: Android with a hardware keyboard has the same geometry as iOS
// (touch-only, no software keyboard) but no accessory bar; the reserve opened
// an empty gap under the composer a second after focus.
test("Android touch device with a hardware keyboard never reserves", async (t) => {
  const f = await mountAccessoryFixture(t, { touchOnly: true, userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36" });
  try {
    f.textarea.focus(); await f.settle();
    assert.equal(f.shell.style.height, "812px");
  } finally { await f.cleanup(); }
});
