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
  navigator: { configurable: true, value: win.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  requestAnimationFrame: { configurable: true, value: (fn: FrameRequestCallback) => { frames.set(++nextFrame, fn); return nextFrame; } },
  cancelAnimationFrame: { configurable: true, value: (id: number) => frames.delete(id) },
});
const Wrapper = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
for (const path of ["../AppMainNav", "../system/SystemStatusBanners", "../AppPreferencesSync", "../PageTitle", "../AppEventStream", "../PerformanceOverlay", "../ClientConsoleBoot", "../DebugLogPanel", "../spotlight/SpotlightHost","../tasks/GlobalTaskModal", "../chat/GlobalApprovalModal", "../notifications/PendingApprovalsSync", "../NavigationShortcutDispatcher", "../appActions/AppActionHost", "../chat/AutopilotNavigator", "../nativeShell/NativeShellBridge", "../chat/PreCallHost","../chat/directMessage/DirectReplyPopups"]) mock.module(path, { defaultExport: () => null });
// Real lazy loading, but the browser never goes idle, so nothing preloads.
Object.assign(win, { requestIdleCallback: () => 0 });
mock.module("@/lib/routing", { namedExports: { usePathname: () => "/chat" } });
mock.module("@/lib/preferences", { namedExports: { PreferencesProvider: Wrapper } });
mock.module("@/lib/dismissStartupSplash", { namedExports: { dismissStartupSplash: () => {} } });
mock.module("../VoiceCallContext", { namedExports: { VoiceCallProvider: Wrapper, useVoiceCall: () => ({ isInCall: false }) } });
mock.module("../chat/stream/ChatStreamContext", { namedExports: { ChatStreamProvider: Wrapper } });
mock.module("../spotlight/SpotlightContext", { namedExports: { SpotlightProvider: Wrapper } });
mock.module("../notifications", { namedExports: { NotificationHost: () => null } });
mock.module("../chat/WorkspaceSplitLayout", { defaultExport: Wrapper });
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
      assert.equal(input.value, "unchanged draft"); assert.equal(document.activeElement === input, focused);
      vv.offsetTop += 8; vv.dispatchEvent(new win.Event("scroll")); await flush(); assert.equal(shell.style.top, `${vv.offsetTop}px`, "scroll-only offset applies next frame");
      vv.dispatchEvent(new win.Event("resize")); await act(async () => root.unmount()); assert.equal(frames.size, 0, "pending frame canceled on unmount");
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
