#!/usr/bin/env node
// Runs the chat's in-page layout checks (*.browser.tsx) in headless Chrome.
//
// Each check mounts real components on fixture data and samples them frame by
// frame. This boots Vite on the keystroke budget test's fixture backend, imports
// each check in the page and fails if it reports anything but ok.
//
// Adding a check: export an async function returning { ok, checks } (or
// { ok, results: [{ ok, checks }] }), append it to CHECKS, then
//   make ci-browser-checks
//
// Run: node scripts/browser-checks/run.mjs [name ...]   (no name = all)
// Chrome: $CHROME_PATH, else /usr/bin/google-chrome.

import { createServer } from "vite";
import { chromium } from "playwright-core";
import { createFixtureBackend } from "../keystroke-budget/fixtures.mjs";

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const CHECKS = [
  { name: "sent-message-stays", module: "/src/app/chat/viewport/sentMessageStays.browser.tsx", run: "verifySentMessageStays" },
  { name: "image-send-stays", module: "/src/app/chat/viewport/imageSendStays.browser.tsx", run: "verifyImageSendStays" },
  { name: "first-message-clears-bar", module: "/src/app/chat/viewport/firstMessageClearsBar.browser.tsx", run: "verifyFirstMessageClearsBar" },
  { name: "nothing-moves", module: "/src/app/chat/viewport/nothingMoves.browser.tsx", run: "verifyAllWidths" },
  { name: "live-card-folds", module: "/src/app/chat/viewport/liveCardFolds.browser.tsx", run: "verifyLiveCardFolds" },
  { name: "first-thought-stays", module: "/src/app/chat/viewport/firstThoughtStays.browser.tsx", run: "verifyFirstThoughtStays" },
  { name: "thought-marker", module: "/src/app/chat/viewport/thoughtMarker.browser.tsx", run: "verifyThoughtMarker" },
  { name: "offscreen-thoughts", module: "/src/app/chat/viewport/offscreenThoughts.browser.tsx", run: "verifyOffscreenThoughts" },
  { name: "compaction-markers", module: "/src/app/chat/status/inlineCompaction.browser.tsx", run: "verifyCompactionMarkers" },
  { name: "deferred-tool-cards", module: "/src/app/chat/viewport/deferredToolCards.browser.tsx", run: "verifyDeferredToolCards" },
  { name: "narrow-pane", module: "/src/app/chat/viewport/narrowPane.browser.tsx", run: "verifyNarrowPane" },
  { name: "pills-clear-pointer", module: "/src/app/notifications/pillsClearPointer.browser.tsx", run: "verifyPillsClearPointer" },
];

const names = process.argv.slice(2);
const unknown = names.filter((name) => !CHECKS.some((check) => check.name === name));
if (unknown.length) {
  console.error(`browser checks: no such check: ${unknown.join(", ")} (have ${CHECKS.map((check) => check.name).join(", ")})`);
  process.exit(2);
}
const selected = names.length ? CHECKS.filter((check) => names.includes(check.name)) : CHECKS;

const started = Date.now();
const fx = createFixtureBackend();
const server = await createServer({
  configFile: "vite.config.ts",
  plugins: [fx.plugin],
  server: { port: 0, host: "127.0.0.1", strictPort: false },
  logLevel: "error",
});
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const failures = [];
try {
  for (const viewport of VIEWPORTS) for (const check of selected) await runCheck(check, viewport);
} finally {
  await browser.close();
  await server.close();
}
console.log(`browser checks: ${failures.length ? `FAIL (${failures.length})` : "pass"} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
for (const failure of failures) console.log(`  ✗ ${failure}`);
process.exit(failures.length ? 1 : 0);

async function runCheck({ name, module, run }, viewport) {
  const page = await browser.newPage({ viewport });
  // The real mouse, for checks where what is under a resting pointer matters.
  await page.exposeFunction("__movePointer", (x, y) => page.mouse.move(x, y));
  const began = Date.now();
  const took = () => `${((Date.now() - began) / 1000).toFixed(1)}s`;
  try {
    const result = await evaluate(page, module, run);
    const problems = result?.ok === true ? [] : describe(result);
    console.log(`${problems.length ? "✗" : "✓"} ${viewport.width}px ${name} (${took()})`);
    for (const problem of problems) failures.push(`${name} at ${viewport.width}px: ${problem}`);
  } catch (error) {
    console.log(`✗ ${viewport.width}px ${name} (${took()})`);
    failures.push(`${name} at ${viewport.width}px: ${String(error.message ?? error).split("\n")[0]}`);
  } finally {
    await page.close();
  }
}

async function evaluate(page, module, run) {
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto(`${origin}/chat/alpha`);
      await page.waitForSelector("[data-composer-enter-background]", { timeout: 15_000 });
      return await page.evaluate(async ([path, fn]) => (await import(path))[fn](), [module, run]);
    } catch (error) {
      // Vite may reload once while it optimizes dependencies on a cold cache.
      // A check that threw is a real failure, never retried.
      if (attempt === 2 || !/context was destroyed|dynamically imported module|Timeout/i.test(String(error))) throw error;
    }
  }
}

function describe(result) {
  const parts = result?.results ?? [result];
  return parts.filter((part) => part?.ok !== true).map((part) => {
    const failed = Object.entries(part?.checks ?? {}).filter(([, ok]) => !ok).map(([key]) => key);
    const where = [part?.width && `${part.width}px pane`, part?.scrolledUp && "scrolled up"].filter(Boolean).join(", ");
    return `${failed.join(", ") || "returned no passing result"}${where ? ` (${where})` : ""}`;
  });
}
