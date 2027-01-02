#!/usr/bin/env node
// Runs the chat's in-page layout checks (*.browser.tsx) in headless Chrome.
//
// Each check mounts real components on fixture data and samples them frame by
// frame. This builds the app once with the checks in it, serves it on the
// keystroke budget test's fixture backend, runs each check in a page of its own
// and fails if it reports anything but ok. (Loading the app unbuilt costs 15
// seconds of CPU a page, which starves the checks running beside it.)
//
// Checks run side by side, each in a Chrome of its own: tabs of one Chrome share
// its frame clock, focus and mouse. As many run at once as this machine's CPUs
// and free memory (or its container's limit) carry; BROWSER_CHECK_WORKERS=1 runs them one by one.
//
// Adding a check: export a function from a *.browser.ts(x) file that returns
// { ok, checks }, or named results ({ name, ok }) in a list or under `results`
// or `checks`; append it to CHECKS, then
//   make ci-browser-checks
// `once` runs it at the first width only, for a check that sets its own widths
// or measures no layout. `viewports` gives it others than these. `touch` makes the ones narrower than a computer touch screens.
// `plainHttp` opens the app as at a network address without https, where browsers take features away. registered.test.mjs fails on a file missing from CHECKS.
//
// Run: node scripts/browser-checks/run.mjs [name ...]   (no name = all)
// Chrome: $CHROME_PATH, else /usr/bin/google-chrome.

import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, freemem, tmpdir, totalmem } from "node:os";
import { extname, join } from "node:path";
import { build, createServer } from "vite";
import { chromium } from "playwright-core";
import { createFixtureBackend } from "../keystroke-budget/fixtures.mjs";

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
// `seconds`: roughly how long a slow check takes, to start it first.
const CHECKS = [
  { name: "sent-message-stays", module: "/src/app/chat/viewport/sentMessageStays.browser.tsx", run: "verifySentMessageStays" },
  { name: "queued-rows-stay", module: "/src/app/chat/viewport/queuedRowsStay.browser.tsx", run: "verifyQueuedRowsStay", seconds: 70 },
  { name: "picked-up-stays", module: "/src/app/chat/viewport/pickedUpStays.browser.tsx", run: "verifyPickedUpStays", touch: true },
  { name: "queue-dock", module: "/src/app/chat/queueDock/queueDock.browser.tsx", run: "verifyQueueDock" },
  { name: "queue-reading", module: "/src/app/chat/viewport/queuedRowsStay.browser.tsx", run: "verifyReadingTheQueue", seconds: 40 },
  { name: "divider-stays", module: "/src/app/chat/threads/dividerStays.browser.tsx", run: "verifyDividerStays", seconds: 15 },
  { name: "queued-edit-stays", module: "/src/app/chat/viewport/queuedEditStays.browser.tsx", run: "verifyQueuedEditStays", seconds: 65 },
  { name: "queued-send-joins", module: "/src/app/chat/viewport/queuedSendJoins.browser.tsx", run: "verifyQueuedSendJoins" },
  { name: "narration-in-reply", module: "/src/app/chat/narrator/narrationInReply.browser.tsx", run: "verifyNarrationInReply", viewports: [{ width: 1440, height: 900 }, { width: 430, height: 932 }, { width: 390, height: 844 }, { width: 320, height: 568 }] },
  { name: "call-words-stay", module: "/src/app/chat/viewport/callWordsStay.browser.tsx", run: "verifyCallWordsStay" },
  { name: "background-job-list", module: "/src/app/chat/backgroundJobList.browser.tsx", run: "verifyBackgroundJobList" },
  { name: "image-send-stays", module: "/src/app/chat/viewport/imageSendStays.browser.tsx", run: "verifyImageSendStays" },
  { name: "first-message-clears-bar", module: "/src/app/chat/viewport/firstMessageClearsBar.browser.tsx", run: "verifyFirstMessageClearsBar" },
  { name: "nothing-moves", module: "/src/app/chat/viewport/nothingMoves.browser.tsx", run: "verifyAllWidths", seconds: 35 },
  { name: "one-line-bar", module: "/src/app/chat/changedFiles/oneLineBar.browser.tsx", run: "verifyOneLineBar", once: true },
  { name: "live-card-folds", module: "/src/app/chat/viewport/liveCardFolds.browser.tsx", run: "verifyLiveCardFolds", seconds: 115 },
  { name: "first-thought-stays", module: "/src/app/chat/viewport/firstThoughtStays.browser.tsx", run: "verifyFirstThoughtStays" },
  { name: "thought-marker", module: "/src/app/chat/viewport/thoughtMarker.browser.tsx", run: "verifyThoughtMarker", seconds: 42 },
  { name: "offscreen-thoughts", module: "/src/app/chat/viewport/offscreenThoughts.browser.tsx", run: "verifyOffscreenThoughts", seconds: 50 },
  { name: "compaction-markers", module: "/src/app/chat/status/inlineCompaction.browser.tsx", run: "verifyCompactionMarkers" },
  { name: "deferred-tool-cards", module: "/src/app/chat/viewport/deferredToolCards.browser.tsx", run: "verifyDeferredToolCards", seconds: 27 },
  { name: "narrow-pane", module: "/src/app/chat/viewport/narrowPane.browser.tsx", run: "verifyNarrowPane" },
  { name: "author-tab-overlap", module: "/src/app/chat/viewport/authorTabOverlap.browser.tsx", run: "verifyAuthorTabOverlap", seconds: 31 },
  { name: "pills-clear-pointer", module: "/src/app/notifications/pillsClearPointer.browser.tsx", run: "verifyPillsClearPointer", seconds: 24 },
  { name: "menu-still-mouse", module: "/src/app/_components/menuStillMouse.browser.tsx", run: "verifyMenuStillMouse" },
  { name: "settings-page-groups", module: "/src/app/_components/settingsPageGroups.browser.tsx", run: "verifySettingsPageGroups" },
  { name: "board-beside-chat", module: "/src/app/(app)/(dashboard)/tasks/board/boardBesideChat.browser.tsx", run: "verifyBoardBesideChat" },
  { name: "board-side-scroll", module: "/src/app/(app)/(dashboard)/tasks/board/boardSideScroll.browser.tsx", run: "verifyBoardSideScroll", touch: true, viewports: [{ width: 1440, height: 900 }, { width: 1024, height: 900 }, { width: 390, height: 844 }], seconds: 25 },
  { name: "typing-popup-notices", module: "/src/app/notifications/typingPopupNotices.browser.tsx", run: "verifyTypingPopupNotices" },
  { name: "mermaid-diagram", module: "/src/lib/mermaidDiagram.browser.tsx", run: "verifyMermaidDiagram" },
  { name: "page-chrome", module: "/src/app/pageChrome.browser.tsx", run: "verifyPageChrome" },
  { name: "flush-bars", module: "/src/app/flushBars.browser.tsx", run: "verifyFlushBars", seconds: 30 },
  { name: "home-edit", module: "/src/app/(app)/(dashboard)/homeEdit.browser.tsx", run: "verifyHomeEdit" },
  { name: "home-look-at", module: "/src/app/(app)/(dashboard)/homeLookAt.browser.tsx", run: "verifyHomeLookAt" },
  { name: "call-end-taps", module: "/src/app/chat/callEndTaps.browser.tsx", run: "verifyCallEndTaps", seconds: 27 },
  { name: "page-handoff", module: "/src/app/chat/pageHandoff.browser.tsx", run: "verifyPageHandoff", touch: true },
  { name: "browse-session", module: "/src/app/chat/viewport/browseSession.browser.tsx", run: "verifyBrowseSession", seconds: 25 },
  { name: "page-handoff-stream", module: "/src/app/chat/viewport/pageHandoffStream.browser.tsx", run: "verifyPageHandoffStream", seconds: 30 },
  { name: "history-scroll", module: "/src/app/chat/history/historyScroll.browser.tsx", run: "runHistoryScrollBrowserTests", once: true },
  { name: "history-under-stream", module: "/src/app/chat/history/historyUnderStream.browser.tsx", run: "runHistoryUnderStreamBrowserTests", once: true },
  { name: "latest-navigation", module: "/src/app/chat/history/latestNavigation.browser.tsx", run: "runLatestNavigationBrowserTests", once: true },
  { name: "activity-refresh", module: "/src/app/chat/activity/activityRefresh.browser.tsx", run: "runActivityRefreshBrowserTest", once: true },
  { name: "content-anchor", module: "/src/app/chat/viewport/contentAnchor.browser.ts", run: "runContentAnchorBrowserTests", once: true },
  { name: "compact-results", module: "/src/app/chat/toolResults/compactResults.browser.tsx", run: "runCompactResultBrowserTests", once: true },
  { name: "outgoing-message", module: "/src/app/chat/toolResults/outgoingMessage.browser.tsx", run: "runOutgoingMessageBrowserTests", once: true },
  { name: "tool-diff-wrap", module: "/src/app/chat/viewport/toolDiffWrap.browser.tsx", run: "verifyToolDiffWrap", once: true },
  { name: "tab-return", module: "/src/app/chat/viewport/tabReturn.browser.tsx", run: "verifyAllWidths", once: true, seconds: 30 },
  { name: "tool-grid-row", module: "/src/app/chat/toolGridRow.browser.tsx", run: "runToolGridRowBrowserTests" },
  { name: "picture-cards", module: "/src/app/chat/toolGridRow.browser.tsx", run: "runPictureCardsBrowserTests", once: true, seconds: 120 },
  { name: "completion-handoff", module: "/src/app/chat/viewport/completionHandoff.browser.tsx", run: "verifyCompletionHandoff" },
  { name: "question-bar", module: "/src/app/chat/questionBar.browser.tsx", run: "verifyQuestionBar" },
  { name: "scroll-lock", module: "/src/app/chat/viewport/scrollLock.browser.tsx", run: "runScrollLockBrowserTests", seconds: 25 },
  { name: "load-older-stays", module: "/src/app/chat/viewport/loadOlderStays.browser.tsx", run: "verifyLoadOlderStays", touch: true, seconds: 70 },
  { name: "dictation-auto-send", module: "/src/app/dictation/dictationAutoSend.browser.tsx", run: "verifyDictationAutoSend", touch: true, seconds: 40 },
  { name: "open-whole-card", module: "/src/app/chat/viewport/openWholeCard.browser.tsx", run: "verifyOpenWholeCard", seconds: 60 },
  { name: "playground-scroll-out", module: "/src/app/(app)/(dashboard)/playground/scrollOut.browser.tsx", run: "verifyScrollOut", touch: true, viewports: [{ width: 390, height: 844 }, { width: 833, height: 925 }], seconds: 25 },
  { name: "playground-pinch-zoom", module: "/src/app/(app)/(dashboard)/playground/scrollOut.browser.tsx", run: "verifyPinchZoom", touch: true, viewports: [{ width: 390, height: 844 }, { width: 833, height: 925 }], seconds: 30 },
  { name: "playground-forms", module: "/src/app/(app)/(dashboard)/playground/scrollOut.browser.tsx", run: "verifyForms", once: true },
  { name: "reply-player", module: "/src/app/audioWorklet.browser.ts", run: "verifyReplyPlayer", once: true },
  { name: "reply-player-plain-http", module: "/src/app/audioWorklet.browser.ts", run: "verifyReplyPlayer", once: true, plainHttp: true },
];

const names = process.argv.slice(2);
const unknown = names.filter((name) => !CHECKS.some((check) => check.name === name));
if (unknown.length) {
  console.error(`browser checks: no such check: ${unknown.join(", ")} (have ${CHECKS.map((check) => check.name).join(", ")})`);
  process.exit(2);
}
const selected = names.length ? CHECKS.filter((check) => names.includes(check.name)) : CHECKS;

const PLAIN_HTTP_HOST = "plain-http.test";
const started = Date.now();
const fx = createFixtureBackend();
const app = await buildApp();
const server = await createServer({
  configFile: "vite.config.ts",
  plugins: [fx.plugin, serveApp(app)],
  server: { port: 0, host: "127.0.0.1", strictPort: false },
  logLevel: "error",
});
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const launch = () => chromium.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--autofill-server-url=http://127.0.0.1:9/", `--host-resolver-rules=MAP ${PLAIN_HTTP_HOST} 127.0.0.1`],
});

const queue = selected.flatMap((check) => (check.viewports ?? (check.once ? VIEWPORTS.slice(0, 1) : VIEWPORTS))
  .map((viewport) => ({ check, viewport })))
  // The longest first, so none is left running alone at the end.
  .sort((a, b) => (b.check.seconds ?? 0) - (a.check.seconds ?? 0));
const failures = [];
try {
  await Promise.all(Array.from({ length: Math.min(workerCount(), queue.length) }, worker));
} finally {
  await server.close();
}
console.log(`browser checks: ${failures.length ? `FAIL (${failures.length})` : "pass"} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
for (const failure of failures) console.log(`  ✗ ${failure}`);
process.exit(failures.length ? 1 : 0);

/**
 * A check averages half a CPU with bursts above one, and its Chrome takes about 500 MB beside the 2 GB that isn't a check's.
 * On a shared machine only what is free now counts, less 6 GB for everything else running there.
 */
function workerCount() {
  const asked = Number(process.env.BROWSER_CHECK_WORKERS);
  if (asked >= 1) return Math.floor(asked);
  const limit = process.constrainedMemory();
  const contained = limit > 0 && limit < totalmem();
  const memoryGb = (contained ? limit : Math.min(totalmem(), freemem() - 6 * 1024 ** 3)) / 1024 ** 3;
  return Math.max(1, Math.floor(Math.min(availableParallelism() * 1.25, (memoryGb - 2) / 0.6)));
}

/** The app's files by path, built in memory. `window.__browserChecks` imports a check by its module path. */
async function buildApp() {
  const imports = selected.map(({ module }) => `${JSON.stringify(module)}: () => import(${JSON.stringify(module)})`);
  const outDir = mkdtempSync(join(tmpdir(), "browser-checks-"));
  try {
    const { output } = await build({
      configFile: "vite.config.ts",
      logLevel: "error",
      plugins: [{
        name: "browser-checks",
        transform: (code, id) => id.endsWith("/src/main.tsx") ? `${code}\nwindow.__browserChecks = {${imports.join(", ")}};` : null,
      }],
      build: { outDir, write: false, minify: false, cssMinify: false, sourcemap: false, copyPublicDir: false, reportCompressedSize: false },
    });
    return new Map(output.map((file) => [`/${file.fileName}`, file.code ?? file.source]));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

/** Answers with the built app; what it doesn't have (`/api`, public files) is Vite's and the fixtures' to answer. */
function serveApp(files) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm" };
  return {
    name: "browser-checks-app",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url.split("?")[0].replace(/^\/chat\/.*/, "/index.html");
        if (!files.has(path)) return next();
        res.setHeader("content-type", types[extname(path)] ?? "application/octet-stream");
        res.end(files.get(path));
      });
    },
  };
}

async function worker() {
  const browser = await launch();
  try {
    for (let next = queue.shift(); next; next = queue.shift()) await runCheck(browser, next.check, next.viewport);
  } finally {
    await browser.close();
  }
}

async function runCheck(browser, { name, module, run, touch, plainHttp }, viewport) {
  const phone = !!touch && viewport.width < 1000;
  const page = await browser.newPage({ viewport, hasTouch: phone, isMobile: phone });
  // The real mouse, for checks where what is under a resting pointer matters.
  await page.exposeFunction("__movePointer", (x, y) => page.mouse.move(x, y));
  await page.exposeFunction("__mouseButton", (press) => page.mouse[press]());
  await page.exposeFunction("__tap", (x, y) => page.mouse.click(x, y));
  // A shorter window, and the edges a phone keeps for its notch and home bar.
  const cdp = await page.context().newCDPSession(page);
  await page.exposeFunction("__setScreen", async (height, insets) => {
    await page.setViewportSize({ width: viewport.width, height: height ?? viewport.height });
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
  });
  // One finger along `points`, which the browser may take to scroll with, as on a phone.
  await page.exposeFunction("__finger", async (points) => {
    const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    for (const [i, [x, y]] of points.entries()) await touch(i ? "touchMove" : "touchStart", [{ x, y }]);
    await touch("touchEnd", []);
  });
  // Two fingers `apart` pixels from each other around a middle, moving together to `to`.
  await page.exposeFunction("__pinch", async ([x, y], apart, to) => {
    for (let i = 0; i <= 12; i++) {
      const half = (apart + ((to - apart) * i) / 12) / 2;
      await cdp.send("Input.dispatchTouchEvent", { type: i ? "touchMove" : "touchStart", touchPoints: [{ x: x - half, y, id: 0 }, { x: x + half, y, id: 1 }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  });
  // BROWSER_CHECK_SHOTS=<folder> keeps the pictures a check asks for.
  await page.exposeFunction("__shot", (label) => process.env.BROWSER_CHECK_SHOTS
    && page.screenshot({ path: join(process.env.BROWSER_CHECK_SHOTS, `${name}-${label}-${viewport.width}.png`) }).then(() => {}));
  await page.exposeFunction("__slowCpu", (rate) => cdp.send("Emulation.setCPUThrottlingRate", { rate }));
  const began = Date.now();
  const took = () => `${((Date.now() - began) / 1000).toFixed(1)}s`;
  try {
    const result = await evaluate(page, module, run, plainHttp ? origin.replace("127.0.0.1", PLAIN_HTTP_HOST) : origin);
    const problems = describe(result);
    console.log(`${problems.length ? "✗" : "✓"} ${viewport.width}px ${name} (${took()})`);
    for (const problem of problems) failures.push(`${name} at ${viewport.width}px: ${problem}`);
  } catch (error) {
    console.log(`✗ ${viewport.width}px ${name} (${took()})`);
    failures.push(`${name} at ${viewport.width}px: ${String(error.message ?? error).split("\n")[0]}`);
  } finally {
    await page.close();
  }
}

async function evaluate(page, module, run, address) {
  await page.goto(`${address}/chat/alpha`);
  await page.waitForSelector("[data-composer-enter-background]", { timeout: 30_000 });
  return await page.evaluate(async ([path, fn]) => (await window.__browserChecks[path]())[fn](), [module, run]);
}

/** What failed in a result, or why it proves nothing. */
function describe(result) {
  const failed = [];
  let seen = 0;
  const visit = (part, where) => {
    if (!part || typeof part !== "object") return;
    const nested = [part, part.results, part.checks].find(Array.isArray);
    const pane = [where, part.width && `${part.width}px pane`, part.scrolledUp && "scrolled up"].filter(Boolean).join(", ");
    const checks = nested ? [] : Object.entries(part.checks ?? {});
    const before = failed.length;
    for (const child of nested ?? []) visit(child, pane);
    const which = [part.name, pane].filter(Boolean).join(", ");
    for (const [key, ok] of checks) if (!ok) failed.push(which ? `${key} (${which})` : key);
    seen += checks.length;
    if (!("ok" in part)) return;
    seen += 1;
    if (part.ok !== true && failed.length === before) {
      failed.push(`${part.name ?? "not ok"}${pane ? ` (${pane})` : ""}${part.detail ? ` ${JSON.stringify(part.detail).slice(0, 300)}` : ""}`);
    }
  };
  visit(result, "");
  return seen ? failed : ["returned no result"];
}
