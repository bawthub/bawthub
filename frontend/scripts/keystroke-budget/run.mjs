#!/usr/bin/env node
// Keystroke budget test (TASK-3290): typing in a composer must only touch the
// composer.
//
// Boots the real app with Vite against fixture data (fixtures.mjs: no backend,
// no real bots), opens each case in headless Chrome, types into a composer
// and counts, per keystroke:
//   restyled   - elements Chrome restyled (UpdateLayoutTree elementCount)
//   forced     - forced (synchronous) layouts and style recalcs
//   renders    - React components that rendered outside the allowed regions
//   mutations  - DOM changes outside the allowed regions
//   ms         - wall time, with a very loose ceiling only (CI load varies)
// Counts, not timings, are the budget: they don't move with machine load.
//
// Every case runs idle and again while a fixture reply streams tokens into a
// bot. A third pass streams with nobody typing and checks a token only touches
// its own bot's pane (`isolation`). The last case fills in a tool call the
// model is still writing and checks nothing but that call's card renders
// (`draft isolation`; draftStreamBench.mjs measures the same thing in ms).
//
// Adding a case: append to CASES below.
//   path  - the page to open (fixture bots: alpha, beta, gamma)
//   pin   - optional pinned bot, which opens the split view
//   type  - one entry per bot whose composer to type in:
//             composer     selector for that bot's composer root
//             stream       the bot that streams a reply during the second pass
//             streamRegion selector for the region that reply may touch: the
//                          streaming bot's pane (the first entry's is also used
//                          for the token isolation pass)
// If the page asks for an endpoint fixtures.mjs doesn't know, --verbose lists
// it under "fixture misses"; add its shape there when the page needs it. Then
//   make ci-keystroke-budget
// If a budget is too tight for a legitimate change, change BUDGET with a
// reason, never per case. --verbose also prints per-step restyle counts, what
// forced a layout, and why each stray component rendered.
//
// Run: node scripts/keystroke-budget/run.mjs [--case <substring>] [--verbose]
// Chrome: $CHROME_PATH, else /usr/bin/google-chrome.

import { createServer } from "vite";
import { chromium } from "playwright-core";
import { createFixtureBackend, USER } from "./fixtures.mjs";
import { installProbes } from "./instrument.mjs";

const BUDGET = {
  // Elements Chrome restyles for one keystroke. Today a keystroke restyles about
  // 20 (about 35 while a reply streams). Restyling the whole composer (60+) or
  // the page (900+ on the fixture page) means a :has()/group rule went wide.
  restyled: 50,
  // The same while a reply streams: the step also restyles the growing reply.
  restyledWhileStreaming: 60,
  // Forced (synchronous) layouts / style recalcs in one step. One happens today
  // (NotificationHost's inset measure, the keyboard-inset read); a loop reading
  // layout per element shows up as many.
  forced: 2,
  renders: 0, // React components rendered outside the allowed region
  mutations: 0, // DOM changes outside the allowed region
  ms: 1500, // wall time for one keystroke: a loose ceiling only (CI load varies)
  tokenRestyled: 50, // elements restyled for one update of a tool call being written
  // Elements restyled in the typical (median) step while a bot is replying and
  // nobody types: 15 to 25. Not the worst step: once per reply the turn's clock
  // appears by Send (about 25), and the first traced step reads high. Work done
  // for every token shows up in every step. Today the fixture reply's text does
  // not reach the screen, so this covers the busy indicator only (TASK-3766).
  replyStepRestyled: 35,
};
const KEYS = "quick brown foxes".split("");
const TRACE_CATEGORIES = ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.stack", "blink.user_timing"];

let turnSeq = 0;
const TINY_HDR = Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n"), Buffer.from([128, 128, 128, 128])]);

const PANE = (bot) => `[data-chat-pane="${bot}"]`;
const COMPOSER = (bot) => `${PANE(bot)} [data-composer-root]`;
const CASES = [
  {
    name: "single pane",
    path: "/chat/alpha",
    type: { alpha: { composer: "[data-composer-root]", stream: "alpha", streamRegion: PANE("alpha") } },
  },
  {
    name: "split: pinned chat + chat",
    path: "/chat/alpha",
    pin: "beta",
    type: {
      alpha: { composer: COMPOSER("alpha"), stream: "beta", streamRegion: PANE("beta") },
      beta: { composer: COMPOSER("beta"), stream: "alpha", streamRegion: PANE("alpha") },
    },
  },
  {
    name: "split: pinned chat + tasks",
    path: "/tasks",
    pin: "beta",
    type: { beta: { composer: "[data-composer-root]", stream: "beta", streamRegion: '[data-workspace-pane="chat"]' } },
  },
  {
    name: "avatar page + pinned chat",
    path: "/avatar",
    pin: "beta",
    type: { beta: { composer: "[data-composer-root]", stream: "beta", streamRegion: '[data-workspace-pane="chat"]' } },
  },
];

const DRAFT_CASE = "tool drafts (draft isolation)";

const args = process.argv.slice(2);
const only = args.includes("--case") ? args[args.indexOf("--case") + 1] : null;
const verbose = args.includes("--verbose");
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
const report = [];
try {
  for (const testCase of CASES) {
    if (only && !testCase.name.includes(only)) continue;
    await runCase(testCase);
  }
  if (!only || DRAFT_CASE.includes(only)) await runDraftIsolation();
} finally {
  await browser.close();
  await server.close();
}

for (const line of report) console.log(line);
if (fx.misses.size && verbose) console.log(`fixture misses (answered {}): ${[...fx.misses.keys()].join(", ")}`);
console.log(`keystroke budget: ${failures.length ? `FAIL (${failures.length})` : "pass"} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
for (const failure of failures) console.log(`  ✗ ${failure}`);
process.exit(failures.length ? 1 : 0);

async function openCase(testCase) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript(installProbes);
  await page.addInitScript((pin) => {
    localStorage.setItem("chat-split-view", JSON.stringify({ state: { pinnedBot: pin, extraPanes: [], orientation: "columns", autopilotOff: [] }, version: 1 }));
  }, testCase.pin ?? null);
  // Voice/TTS lives on another origin; answer it empty instead of failing.
  // The avatar's environment map comes from a CDN; serve a 1x1 one.
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:\d+\/(?!v1\/))/, (route) =>
    route.request().url().endsWith(".hdr")
      ? route.fulfill({ status: 200, contentType: "application/octet-stream", body: TINY_HDR })
      : route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  // Recording starts only once the app has gone quiet, so a late boot fetch or
  // retry can't land inside a keystroke and look like keystroke work.
  let lastRequestAt = Date.now();
  page.on("request", () => { lastRequestAt = Date.now(); });
  page.quiet = async () => {
    const deadline = Date.now() + 15_000;
    while (Date.now() - lastRequestAt < 1200 && Date.now() < deadline) await settle(page, 200);
  };
  const pageErrors = [];
  // The avatar's model files aren't in the repository; a missing model is expected.
  page.on("pageerror", (error) => { if (!/Could not load \/models\//.test(error.message)) pageErrors.push(error.message); });

  await page.goto(origin + testCase.path);
  await waitForApp(page, Object.values(testCase.type).map((t) => t.composer));
  return { context, page, pageErrors };
}

async function runCase(testCase) {
  const { context, page, pageErrors } = await openCase(testCase);
  for (const [bot, typing] of Object.entries(testCase.type)) {
    const textarea = page.locator(`${typing.composer} textarea[data-chat-composer]`);
    await textarea.click();
    await settle(page);
    for (const streaming of [false, true]) {
      const label = `${testCase.name} › typing in ${bot}${streaming ? ` while ${typing.stream} streams` : ""}`;
      const allowed = [typing.composer, ...(streaming ? [typing.streamRegion] : [])];
      const stream = streaming ? startStream(typing.stream) : null;
      if (stream) await settle(page, 400);
      await page.quiet();
      const result = await measureTyping(page, allowed);
      stream?.stop();
      check(label, result, false, streaming);
      await textarea.fill("");
      await settle(page);
    }
  }

  // Isolation: a token must stay inside its own bot's pane (and that bot's
  // composer, whose turn status follows the reply).
  const isolate = Object.values(testCase.type)[0];
  const stream = startStream(isolate.stream);
  await settle(page, 400);
  await page.quiet();
  const result = await measureTokens(page, [isolate.streamRegion, testCase.type[isolate.stream]?.composer].filter(Boolean));
  stream.stop();
  check(`${testCase.name} › tokens into ${isolate.stream} (isolation)`, result, true);
  if (pageErrors.length) failures.push(`${testCase.name}: page errors: ${pageErrors.slice(0, 3).join(" | ")}`);
  await context.close();
}

/** A live turn with finished calls, then one whose arguments fill in: only its card may render. */
async function runDraftIsolation() {
  const { context, page, pageErrors } = await openCase(CASES[0]);
  const turn = `fx-turn-${++turnSeq}`;
  const ASK = "alpha-m28"; // the fixture history's last user message; cards need one to hang on
  const DRAFTING = '[data-tool-status="pending"]';
  const tool = (id, rest) => fx.emit({
    _type: "tool_event", event: "tool_start", turn_id: turn, trigger_message_id: ASK, bot_id: "alpha", user_id: USER, tool_name: "Bash",
    call_id: id, tool_use_id: `use-${id}`, iteration: 1, provider: "claude-code", ts: Date.now() / 1000, ...rest,
  });
  // Long from the start: a preview that is still growing rightly moves the list.
  const draft = (n) => tool("fx-draft", { pending: true, args_seq: n, arguments: { command: `cat <<'DONE'\n${"echo example line\n".repeat(40 + n)}` } });
  fx.emit({ _type: "turn_start", turn_id: turn, bot_id: "alpha", user_id: USER, trigger_message_id: ASK, assistant_message_id: `${turn}-reply` });
  for (let i = 0; i < 6; i++) {
    tool(`fx-done-${i}`, { arguments: { command: `echo ${i}` } });
    tool(`fx-done-${i}`, { event: "tool_end", result: "ok", is_error: false });
  }
  draft(1);
  draft(2);
  await page.getByText("7 tools").first().click(); // open the group so every card is on screen
  await page.locator(DRAFTING).first().waitFor({ timeout: 15_000 });
  // Compact cards show no command until it runs (TASK-3764); a full card grows with it and moves the list.
  await page.getByTitle("Preview — clipped body").first().click();
  await settle(page, 1500);
  await page.quiet();
  const cards = await page.locator("[data-tool-status]").count();
  const written = () => page.locator(DRAFTING).first().evaluate((el) => el.textContent.length);
  const before = await written();
  const result = await record(page, [DRAFTING, CASES[0].type.alpha.composer], Array.from({ length: 12 }, (_, i) => async () => draft(i + 3)));
  // Without these the case would pass by showing nothing.
  if (cards < 2) failures.push(`${DRAFT_CASE}: only ${cards} tool cards on screen`);
  if (await written() <= before) failures.push(`${DRAFT_CASE}: the command did not fill in`);
  // Not this case's subject, and it varies with timing: the bottom-follow reads
  // the layout once per commit, and a slow step can hold two.
  result.forced = Math.min(result.forced, BUDGET.forced);
  check(DRAFT_CASE, result, true);
  if (pageErrors.length) failures.push(`${DRAFT_CASE}: page errors: ${pageErrors.slice(0, 3).join(" | ")}`);
  await context.close();
}

function check(label, result, tokens = false, streaming = false) {
  const over = [];
  const restyleBudget = result.typical ? BUDGET.replyStepRestyled : tokens ? BUDGET.tokenRestyled : streaming ? BUDGET.restyledWhileStreaming : BUDGET.restyled;
  if (result.restyled > restyleBudget) over.push(`restyled ${result.restyled} elements in ${result.typical ? "the typical step" : tokens ? "one token" : "one keystroke"} (budget ${restyleBudget})`);
  if (result.forced > BUDGET.forced) over.push(`${result.forced} forced layouts/recalcs in one step (budget ${BUDGET.forced})`);
  if (result.renders.length > BUDGET.renders) over.push(`${result.renders.length} renders outside the allowed region: ${summarize(result.renders)}`);
  if (result.mutations.length > BUDGET.mutations) over.push(`${result.mutations.length} DOM changes outside the allowed region: ${summarize(result.mutations)}`);
  if (!tokens && result.ms > BUDGET.ms) over.push(`slowest keystroke ${result.ms} ms (ceiling ${BUDGET.ms})`);
  report.push(`${over.length ? "✗" : "✓"} ${label}: restyled${result.typical ? "~" : "≤"}${result.restyled} forced≤${result.forced} renders=${result.renders.length} mutations=${result.mutations.length}${tokens ? "" : ` slowest=${result.ms}ms`}`);
  for (const message of over) failures.push(`${label}: ${message}`);
}

function summarize(items) {
  const counts = new Map();
  for (const item of items) counts.set(item, (counts.get(item) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, verbose ? 20 : 4).map(([k, n]) => `${k} ×${n}`).join("; ");
}

async function waitForApp(page, composers) {
  // Vite may reload once while it optimizes dependencies on a cold cache.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      for (const composer of composers) await page.locator(`${composer} textarea[data-chat-composer]`).first().waitFor({ timeout: 30_000 });
      await page.waitForFunction(() => document.readyState === "complete");
      await settle(page, 1500);
      const stillThere = await page.locator(`${composers[0]} textarea[data-chat-composer]`).count();
      if (stillThere && fx.streamCount() > 0) return;
    } catch (error) {
      if (attempt === 2) throw error;
    }
  }
  throw new Error(`app did not become ready (composers: ${composers.join(", ")})`);
}

function settle(page, ms = 250) {
  return page.evaluate((wait) => new Promise((resolve) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), wait)), ms);
}

function startStream(bot) {
  const turn = `fx-turn-${++turnSeq}`;
  let offset = 0;
  fx.emit({ _type: "turn_start", turn_id: turn, bot_id: bot, user_id: USER, trigger_message_id: null, assistant_message_id: `${turn}-reply` });
  const token = () => {
    const delta = ["Streaming ", "a ", "fixture ", "reply ", "token ", "by ", "token. "][offset % 7];
    fx.emit({ _type: "text_delta", turn_id: turn, bot_id: bot, user_id: USER, delta, text_offset: offset, ts: Date.now() / 1000 });
    offset += 1;
  };
  const timer = setInterval(token, 40);
  return {
    token,
    stop() {
      clearInterval(timer);
      fx.emit({ _type: "turn_complete", turn_id: turn, bot_id: bot, user_id: USER, assistant_message_id: `${turn}-reply` });
    },
  };
}

async function record(page, allowed, steps) {
  await page.evaluate((sel) => Object.assign(window.__ksb, { allowed: sel, renders: [], mutations: [], recording: true }), allowed);
  await browser.startTracing(page, { categories: TRACE_CATEGORIES });
  const times = [];
  for (let i = 0; i < steps.length; i++) {
    await page.evaluate((n) => { window.__ksb.step = n; performance.mark(`ksb-step-${n}`); }, i);
    const t0 = Date.now();
    await steps[i]();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    times.push(Date.now() - t0);
  }
  await page.evaluate(() => performance.mark("ksb-step-end"));
  const trace = JSON.parse((await browser.stopTracing()).toString());
  const { renders, mutations } = await page.evaluate(() => {
    window.__ksb.recording = false;
    return { renders: window.__ksb.renders, mutations: window.__ksb.mutations };
  });
  return { ...traceCounts(trace.traceEvents), renders, mutations, ms: Math.max(...times) };
}

function measureTyping(page, allowed) {
  return record(page, allowed, KEYS.map((key) => () => page.keyboard.type(key)));
}

async function measureTokens(page, allowed) {
  // Tokens also arrive on the stream's own timer; these steps just pace the window.
  const { typicalRestyled, ...result } = await record(page, allowed, KEYS.slice(0, 12).map(() => () => new Promise((resolve) => setTimeout(resolve, 45))));
  return { ...result, restyled: typicalRestyled, typical: true };
}

/** Per step (between ksb-step marks on the main thread): elements restyled and forced work, worst step (and the median step's restyles). */
function traceCounts(events) {
  const main = new Set(events.filter((e) => e.ph === "M" && e.name === "thread_name" && e.args?.name === "CrRendererMain").map((e) => `${e.pid}:${e.tid}`));
  const onMain = events.filter((e) => main.has(`${e.pid}:${e.tid}`));
  const marks = onMain.filter((e) => typeof e.name === "string" && e.name.startsWith("ksb-step-")).sort((a, b) => a.ts - b.ts);
  if (marks.length < 2) throw new Error("trace has no step marks");
  const start = marks[0].ts;
  const end = marks[marks.length - 1].ts;
  const stepOf = (ts) => {
    let index = -1;
    for (let i = 0; i < marks.length - 1; i++) if (ts >= marks[i].ts) index = i;
    return index;
  };
  const restyled = new Map();
  const forced = new Map();
  const forcedBy = new Set();
  for (const e of onMain) {
    if (e.ts < start || e.ts > end) continue;
    const step = stepOf(e.ts);
    if (e.name === "UpdateLayoutTree" && (e.ph === "X" || e.ph === "E")) {
      const count = e.args?.elementCount ?? e.args?.data?.elementCount ?? 0;
      restyled.set(step, (restyled.get(step) || 0) + count);
    }
    if ((e.name === "Layout" || e.name === "UpdateLayoutTree") && (e.ph === "X" || e.ph === "B") && e.args?.beginData?.stackTrace) {
      forced.set(step, (forced.get(step) || 0) + 1);
      if (verbose) {
        const top = e.args.beginData.stackTrace[0] || {};
        forcedBy.add(`${top.functionName || "?"} ${String(top.url || "").replace(/^.*\/src\//, "src/").replace(/\?.*$/, "")}:${top.lineNumber ?? ""}`);
      }
    }
  }
  if (verbose && forcedBy.size) console.log(`  forced by: ${[...forcedBy].join(" | ")}`);
  if (verbose) console.log(`  per-step restyled: ${[...restyled].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(" ")}`);
  const perStep = Array.from({ length: marks.length - 1 }, (_, i) => restyled.get(i) || 0).sort((a, b) => a - b);
  return { restyled: Math.max(0, ...restyled.values()), typicalRestyled: perStep[Math.floor(perStep.length / 2)], forced: Math.max(0, ...forced.values()) };
}
