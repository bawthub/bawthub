import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { Window, type HTMLButtonElement as HappyButton } from "happy-dom";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const script = html.match(/<script id="startup-recovery">([\s\S]*?)<\/script>/)?.[1];
assert.ok(script);

function boot(path = "/tasks/board?token=secret-query#secret-fragment") {
  const window = new Window({ url: `https://app.example${path}` });
  window.document.body.innerHTML = html.slice(html.indexOf('<body '), html.indexOf('<div id="root">'));
  let now = 100_000;
  let id = 0;
  const timers = new Map<number, () => void>();
  const context = {
    window, document: window.document, location: window.location,
    navigator: window.navigator, history: window.history, URL,
    Date: { now: () => now }, crypto: { randomUUID: () => "test-report-id" },
    setTimeout: (callback: () => void) => { timers.set(++id, callback); return id; },
    clearTimeout: (key: number) => timers.delete(key),
  };
  runInNewContext(script!, context);
  const api = (window as unknown as { __bawtStartup: NonNullable<globalThis.Window["__bawtStartup"]> }).__bawtStartup;
  function advance(ms: number) {
    now += ms;
    const callbacks = [...timers.values()];
    timers.clear();
    callbacks.forEach(callback => callback());
  }
  function report() {
    return window.document.querySelector("textarea")?.value ?? "";
  }
  return { window, api, timers, advance, report, close: () => window.close() };
}

test("HTML provides recovery before any module, CSS bundle or React executes", () => {
  assert.match(html, /data-recovery-reload/);
  assert.match(html, /href="\/" data-recovery-home/);
  assert.match(html, /Sanitized diagnostic report/);
  assert.ok(html.indexOf('id="startup-recovery"') < html.indexOf('src="/src/main.tsx"'));
  const fixture = boot();
  try {
    assert.ok(fixture.window.document.getElementById("app-splash"));
    assert.match(fixture.report(), /App code/);
    assert.equal(fixture.window.document.querySelectorAll(".app-recovery-card").length, 1);
  } finally { fixture.close(); }
});

test("copy-denied browsers expose a selectable sanitized report", async () => {
  const fixture = boot();
  try {
    Object.defineProperty(fixture.window.navigator, "clipboard", {
      value: { writeText: async () => { throw new Error("permission denied"); } },
    });
    fixture.advance(3000);
    fixture.window.document.querySelector<HappyButton>("[data-recovery-copy]")?.click();
    await Promise.resolve();
    await Promise.resolve();
    assert.match(fixture.window.document.querySelector("[data-recovery-copy-status]")?.textContent ?? "", /Select and copy/);
    const field = fixture.window.document.querySelector("textarea");
    assert.ok(fixture.window.document.activeElement === field);
    assert.doesNotMatch(field?.value ?? "", /secret-query|secret-fragment/);
  } finally { fixture.close(); }
});

test("quiet startup escalates after 3 s, but unrelated startup rejection never asserts page failure", () => {
  const fixture = boot();
  try {
    const splash = fixture.window.document.getElementById("app-splash");
    assert.equal(splash?.getAttribute("data-recovery-state"), "quiet");
    const event = new fixture.window.Event("unhandledrejection");
    Object.defineProperty(event, "reason", { value: new Error("Optional telemetry unavailable") });
    fixture.window.dispatchEvent(event);
    assert.equal(splash?.getAttribute("data-recovery-state"), "quiet");
    fixture.advance(3000);
    assert.equal(splash?.getAttribute("data-recovery-state"), "slow");
    assert.equal(splash?.querySelector("h1")?.textContent, "Opening BawtHub");
  } finally { fixture.close(); }
});

test("normal route loading is compact and keeps technical metadata inside diagnostics", () => {
  const fixture = boot();
  try {
    fixture.api.ready();
    const host = fixture.window.document.createElement("div");
    fixture.window.document.body.append(host);
    const panel = fixture.api.mount(host as unknown as HTMLElement, { phase: "route" });
    assert.equal(host.getAttribute("data-recovery-state"), "quiet");
    assert.equal(host.querySelector("h1")?.textContent, "Loading page");
    assert.ok(host.querySelector(".app-recovery-skeleton[aria-hidden='true']"));
    const details = host.querySelector("details");
    assert.ok(details && !details.open);
    for (const selector of ["phase", "elapsed", "route", "report"]) {
      assert.ok(host.querySelector(`[data-recovery-${selector}]`)?.closest("details") === details);
    }
    fixture.advance(3000);
    assert.equal(host.getAttribute("data-recovery-state"), "slow");
    assert.ok(host.querySelector("[data-recovery-reload]"));
    fixture.advance(9000);
    assert.match(host.querySelector("h1")?.textContent ?? "", /taking longer/);
    assert.equal(fixture.timers.size, 0);
    panel.dispose();
  } finally { fixture.close(); }
});

test("partial-chat recovery has one short status and a local return action, with escapes disclosed", () => {
  const fixture = boot("/chat/sample-bot/threads");
  try {
    fixture.api.ready();
    const chat = fixture.window.document.createElement("main");
    chat.textContent = "Existing conversation";
    const host = fixture.window.document.createElement("div");
    fixture.window.document.body.append(chat, host);
    let returns = 0;
    const panel = fixture.api.mount(host as unknown as HTMLElement, {
      phase: "route", contextual: true, returnToChat: () => returns++,
    });
    fixture.advance(12_000);
    assert.equal(host.getAttribute("data-recovery-context"), "chat");
    assert.equal(host.querySelector("h1")?.textContent, "Opening page…");
    assert.ok(host.querySelector(".app-recovery-kicker") === null);
    const details = host.querySelector("details");
    assert.ok(details && !details.open);
    for (const selector of ["message", "reload", "back", "home", "phase", "elapsed", "route", "report", "copy"]) {
      assert.ok(host.querySelector(`[data-recovery-${selector}]`)?.closest("details") === details);
    }
    host.querySelector<HappyButton>("[data-recovery-return]")?.click();
    assert.equal(returns, 1);
    assert.equal(chat.textContent, "Existing conversation");
    panel.dispose();
    assert.equal(host.childElementCount, 0);
    assert.equal(fixture.timers.size, 0);
    assert.equal(chat.textContent, "Existing conversation");
  } finally { fixture.close(); }
});

test("contextual failure keeps retry and sanitized diagnostics without promoting a global reload", () => {
  const fixture = boot("/chat/sample-bot/threads?private=secret-query");
  try {
    fixture.api.ready();
    const host = fixture.window.document.createElement("div");
    fixture.window.document.body.append(host);
    let retries = 0;
    const panel = fixture.api.mount(host as unknown as HTMLElement, {
      phase: "route", contextual: true, failed: true,
      error: "Importing a module script failed: secret-payload", retry: () => retries++,
    });
    assert.equal(host.querySelector("h1")?.textContent, "Page unavailable");
    assert.ok(host.querySelector("[data-recovery-retry]")?.closest("details"));
    host.querySelector<HappyButton>("[data-recovery-retry]")?.click();
    assert.equal(retries, 1);
    assert.doesNotMatch(host.querySelector("textarea")?.value ?? "", /sample-bot|secret-/);
    panel.dispose();
  } finally { fixture.close(); }
});

test("every page's address survives into the report", () => {
  const routes = readFileSync(new URL("../routes.tsx", import.meta.url), "utf8");
  const paths = [...routes.matchAll(/\bpath: "([^"]+)"/g)].map((match) => match[1]);
  const names = new Set(paths.flatMap((path) => path.split("/")).filter((part) => /^[a-z]/.test(part)));
  assert.ok(names.size > 50);
  const allowed = new RegExp(html.match(/allowedSegments = \/(.+)\/;/)![1]);
  assert.deepEqual([...names].filter((name) => !allowed.test(name)), [], "add these to allowedSegments in index.html");
});

test("a hung module honestly escalates and stops its finite UI clock without reloading", () => {
  const fixture = boot();
  try {
    fixture.advance(3000);
    assert.match(fixture.window.document.body.textContent, /Still opening/);
    fixture.advance(9000);
    assert.match(fixture.window.document.body.textContent, /taking longer than expected/);
    assert.match(fixture.window.document.body.textContent, /does not prove a connection failure/);
    assert.equal(fixture.timers.size, 0);
    assert.ok(fixture.window.document.getElementById("app-splash"));
  } finally { fixture.close(); }
});

test("only explicit committed-page handoff removes the bootstrap surface", () => {
  const fixture = boot();
  try {
    fixture.api.build("test-build");
    assert.ok(fixture.window.document.getElementById("app-splash"));
    fixture.api.ready();
    assert.ok(fixture.window.document.getElementById("app-splash") === null);
    assert.equal(fixture.timers.size, 0);
    fixture.api.ready();
  } finally { fixture.close(); }
});

test("reports omit query/hash, dynamic path segments and arbitrary errors; history is bounded", () => {
  const fixture = boot("/chat/private-account/threads/secret-path?password=secret-query#secret-fragment");
  try {
    for (let i = 0; i < 20; i++) fixture.api.record(new Error("Authorization: Bearer secret-payload https://user:pass@host.example/?key=secret"));
    const report = fixture.api.report();
    assert.doesNotMatch(report, /private-account|secret-|Bearer|password|user:pass|host\.example/);
    const value = JSON.parse(report);
    assert.equal(value.route, "/chat/[segment]/threads/[segment]");
    assert.equal(value.errors.length, 8);
    assert.equal(value.reportId, "test-report-id");
    assert.match(value.unavailable, /empty error list does not prove/);
  } finally { fixture.close(); }
});

test("identity and route panels reuse the same controls and preserve the surrounding shell", () => {
  const fixture = boot();
  try {
    fixture.api.ready();
    const nav = fixture.window.document.createElement("nav");
    nav.textContent = "Existing navigation";
    const host = fixture.window.document.createElement("div");
    host.textContent = "Last-resort fallback";
    fixture.window.document.body.append(nav, host);
    let retries = 0;
    const panel = fixture.api.mount(host as unknown as HTMLElement, { phase: "identity", failed: true, error: "HTTP 503", retry: () => retries++ });
    assert.match(host.textContent, /could not open/);
    assert.doesNotMatch(host.textContent, /Last-resort fallback/);
    assert.match(host.querySelector("textarea")?.value ?? "", /HTTP 503/);
    const retry = host.querySelector<HappyButton>("[data-recovery-retry]");
    assert.ok(retry && !retry.hidden);
    retry.click();
    assert.equal(retries, 1);
    assert.equal(nav.textContent, "Existing navigation");
    panel.dispose();
    assert.equal(host.childElementCount, 0);
    assert.equal(fixture.timers.size, 0);
  } finally { fixture.close(); }
});

test("failed main module yields readable diagnostics without main ever running", () => {
  const fixture = boot();
  try {
    fixture.window.dispatchEvent(new fixture.window.ErrorEvent("error", { error: new Error("Importing a module script failed: secret-payload") }));
    assert.match(fixture.window.document.body.textContent, /could not open/);
    assert.match(fixture.report(), /module-load/);
    assert.doesNotMatch(fixture.report(), /secret-payload/);
  } finally { fixture.close(); }
});

test("entry scheduling and route Suspense cannot intentionally hand off to null", () => {
  const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
  const routes = readFileSync(new URL("../routes.tsx", import.meta.url), "utf8");
  const chatLayout = readFileSync(new URL("../app/chat/WorkspaceSplitLayout.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(main, /requestAnimationFrame\(dismissStartupSplash\)/);
  assert.doesNotMatch(routes, /fallback=\{null\}/);
  assert.match(routes, /RootErrorBoundary resetKey=\{location.key\}/);
  assert.doesNotMatch(routes, /const ChatBot(?:Page|Layout) = lazy/);
  assert.match(routes, /import ChatBotPage from/);
  // A compact notice only makes sense when a conversation can remain usable.
  assert.match(chatLayout, /onChat && urlBot \? \{ returnToChat \} : null/);
});

test("recovery belongs to pre-navigation routes and nested chat, not ordinary pages", () => {
  const routes = readFileSync(new URL("../routes.tsx", import.meta.url), "utf8");
  const shell = readFileSync(new URL("../app/(app)/AppLayoutClient.tsx", import.meta.url), "utf8");
  assert.match(routes, /startup = false/);
  assert.match(routes, /startup \|\| chatRecovery\s*\? <RecoverySurface phase="route" \/>\s*: <p role="status"/);
  assert.match(routes, /\{startup \? <UsablePage>\{children\}<\/UsablePage> : children\}/);
  assert.deepEqual([...routes.matchAll(/<S chatRecovery><(\w+) \/>/g)].map((match) => match[1]), [
    "ChatIndexPage", "ChatThreadsIndexPage",
  ]);
  assert.match(routes, /<S startup>\s*<AppLayoutClient>/);
  for (const entry of ["HomePage", "SetupPage", "OAuthConsentPage"]) {
    assert.ok(routes.includes(`<S startup><${entry} />`), `${entry} has no shell navigation while loading`);
  }
  assert.match(routes, /<S><ToolsSettingsModelsPage \/>/);
  assert.match(shell, /useUsablePage\(\)/);
  assert.doesNotMatch(shell, /dismissStartupSplash/);
});
