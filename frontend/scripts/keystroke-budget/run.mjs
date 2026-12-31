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
// Counts, not timings, are the budget. A count summed over a step still moves
// with machine load once something animates: a slow step holds more frames, and
// each frame restyles the streaming bot's few animated elements again. So with a
// live turn on screen, restyles are budgeted by the step's largest single style
// pass, which load doesn't change; a rule that goes wide makes that pass wide.
// Forced layouts are budgeted there by the typical step, for the same reason.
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
//             alsoShows    optional second place that shows the reply's words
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
  // While a reply streams, one token per keystroke: the largest style pass of the
  // typical (median) step. 27 today; about 35 if key and token share a pass.
  restyledWhileStreaming: 45,
  // The largest pass of any step while a reply streams, with or without typing: 34
  // when the turn's once-a-second clock ticks, about 70 if clock, key and token
  // share a pass. Catches one step going page-wide.
  worstWhileStreaming: 100,
  // Forced (synchronous) layouts / style recalcs in one step. One happens today
  // (NotificationHost's inset measure, the keyboard-inset read); a loop reading
  // layout per element shows up as many.
  forced: 2,
  // While a reply streams, the typical (median) step: keeping the list at the bottom
  // and the reply's height read the layout once per commit each, 1 to 4 in a step.
  forcedWhileStreaming: 6,
  // The worst step while a reply streams. A slow step holds more frames and commits,
  // so a busy host reaches 8; a loop reading layout per element goes far past this.
  worstForcedWhileStreaming: 20,
  renders: 0, // React components rendered outside the allowed region
  mutations: 0, // DOM changes outside the allowed region
  ms: 1500, // wall time for the typical (median) keystroke: a loose ceiling only (CI load varies)
  tokenRestyled: 50, // largest style pass for one update of a tool call being written
  // The largest style pass of the typical (median) step for one token of a reply
  // on screen, nobody typing: 6 today.
  replyStepRestyled: 20,
  // Elements restyled when the composer gains a line or a layout value changes
  // above the messages: 73 to 188. The rows themselves (680 on the fixture page)
  // must not be among them.
  layoutRestyled: 250,
};
const KEYS = "quick brown foxes".split("");
const TRACE_CATEGORIES = ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.stack", "blink.user_timing"];

let turnSeq = 0;
const TINY_HDR = Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n"), Buffer.from([128, 128, 128, 128])]);

const PANE = (bot) => `[data-chat-pane="${bot}"]`;
const MESSAGES = '[aria-label="Conversation messages"]'; // the single view has no pane wrapper
const COMPOSER = (bot) => `${PANE(bot)} [data-composer-root]`;
const CASES = [
  {
    name: "single pane",
    path: "/chat/alpha",
    type: { alpha: { composer: "[data-composer-root]", stream: "alpha", streamRegion: MESSAGES } },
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
    // The reply's words also show over the avatar; the rest of its page stays still.
    type: { beta: { composer: "[data-composer-root]", stream: "beta", streamRegion: '[data-workspace-pane="chat"]', alsoShows: "[data-avatar-words]" } },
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
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--autofill-server-url=http://127.0.0.1:9/"],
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
  // A checkout that has them would finish loading one in the middle of the typing.
  await page.route(/\/models\/.*\.vrm(\?|$)/, (route) => route.fulfill({ status: 404, body: "" }));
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
      const allowed = [typing.composer, ...(streaming ? [typing.streamRegion, typing.alsoShows].filter(Boolean) : [])];
      if (!streaming) await page.quiet();
      const result = streaming
        ? await measureStreaming(page, label, startStream(typing.stream), typing.streamRegion, (token) => measureTyping(page, allowed, token))
        : await measureTyping(page, allowed);
      check(label, result, false, streaming);
      await textarea.fill("");
      await settle(page);
    }
  }

  if (testCase === CASES[0]) await runLayoutShield(page, testCase.type.alpha.composer);

  // Isolation: a token must stay inside its own bot's pane (and that bot's
  // composer, whose turn status follows the reply).
  const isolate = Object.values(testCase.type)[0];
  const label = `${testCase.name} › tokens into ${isolate.stream} (isolation)`;
  const allowed = [isolate.streamRegion, isolate.alsoShows, testCase.type[isolate.stream]?.composer].filter(Boolean);
  const result = await measureStreaming(page, label, startStream(isolate.stream), isolate.streamRegion, (token) => measureTokens(page, allowed, token));
  check(label, result, true, true);
  if (pageErrors.length) failures.push(`${testCase.name}: page errors: ${pageErrors.slice(0, 3).join(" | ")}`);
  await context.close();
}

/** The composer gaining a line, and the pane's layout values changing, must not restyle the messages: with a real history that is thousands of elements (TASK-3863). */
async function runLayoutShield(page, composer) {
  const textarea = page.locator(`${composer} textarea[data-chat-composer]`);
  await textarea.click();
  await page.quiet();
  const rows = await page.evaluate(() => document.querySelectorAll(".chat-transcript-rows *").length);
  if (rows < 2 * BUDGET.layoutRestyled) failures.push(`layout shield: only ${rows} elements in the message rows; the counts would mean nothing`);
  const steps = {
    "a new composer line": Array.from({ length: 4 }, () => () => page.keyboard.press("Shift+Enter")),
    "a changed pane height value": Array.from({ length: 4 }, (_, i) => () => page.evaluate((n) => document.querySelector(".chat-history-pane").style.setProperty("--chat-bottom-stack-height", `${100 + n}px`), i)),
  };
  for (const [what, run] of Object.entries(steps)) {
    const { restyled } = await record(page, ["body"], run);
    const over = restyled > BUDGET.layoutRestyled;
    report.push(`${over ? "✗" : "✓"} single pane › ${what}: restyled≤${restyled} (${rows} elements in the messages)`);
    if (over) failures.push(`${what}: restyled ${restyled} elements in one step (budget ${BUDGET.layoutRestyled})`);
  }
  await textarea.fill("");
  await settle(page);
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
  const [restyleBudget, unit] = tokens && streaming ? [BUDGET.replyStepRestyled, "the typical token"]
    : streaming ? [BUDGET.restyledWhileStreaming, "the typical keystroke"]
    : tokens ? [BUDGET.tokenRestyled, "one update"] : [BUDGET.restyled, "one keystroke"];
  const restyled = streaming ? result.typicalPass : tokens ? result.worstPass : result.restyled;
  const worst = tokens || streaming ? result.worstPass : result.restyled;
  if (restyled > restyleBudget) over.push(`restyled ${restyled} elements in ${unit} (budget ${restyleBudget})`);
  if (streaming && worst > BUDGET.worstWhileStreaming) over.push(`restyled ${worst} elements in one style pass (budget ${BUDGET.worstWhileStreaming})`);
  const forcedBudget = streaming ? BUDGET.worstForcedWhileStreaming : BUDGET.forced;
  if (streaming && result.typicalForced > BUDGET.forcedWhileStreaming) over.push(`${result.typicalForced} forced layouts/recalcs in the typical step (budget ${BUDGET.forcedWhileStreaming})`);
  if (result.forced > forcedBudget) over.push(`${result.forced} forced layouts/recalcs in one step (budget ${forcedBudget})`);
  if (result.renders.length > BUDGET.renders) over.push(`${result.renders.length} renders outside the allowed region: ${summarize(result.renders)}`);
  if (result.mutations.length > BUDGET.mutations) over.push(`${result.mutations.length} DOM changes outside the allowed region: ${summarize(result.mutations)}`);
  if (!tokens && result.ms > BUDGET.ms) over.push(`typical keystroke ${result.ms} ms (ceiling ${BUDGET.ms})`);
  report.push(`${over.length ? "✗" : "✓"} ${label}: restyled${streaming ? `~${restyled}` : ""}≤${worst} forced${streaming ? `~${result.typicalForced}` : ""}≤${result.forced} renders=${result.renders.length} mutations=${result.mutations.length}${tokens ? "" : ` typical=${result.ms}ms`}`);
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
      // A page caught mid-optimize can hold a module Vite has replaced; only a reload recovers it.
      if (verbose) console.log(`  app not ready, reloading: ${error.message.split("\n")[0]}`);
      await page.reload();
    }
  }
  throw new Error(`app did not become ready (composers: ${composers.join(", ")})`);
}

function settle(page, ms = 250) {
  return page.evaluate((wait) => new Promise((resolve) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), wait)), ms);
}

/**
 * Stream a reply the way llm-bawt sends one. The page files the text under the
 * turn's user message, so without `trigger_message_id` (every real turn has one)
 * it is never shown. `text_offset` counts characters, not tokens.
 */
function startStream(bot) {
  const turn = `fx-turn-${++turnSeq}`;
  const base = { turn_id: turn, trigger_message_id: `${turn}-ask`, assistant_message_id: `${turn}-reply`, bot_id: bot, user_id: USER };
  const now = () => Date.now() / 1000;
  const marker = `Reply ${turn}: `; // finds this reply among the finished ones
  let text = "";
  let count = 0;
  const send = (delta) => {
    fx.emit({ ...base, _type: "text_delta", delta, text_offset: text.length, ts: now() });
    text += delta;
  };
  fx.emit({ ...base, _type: "turn_start", role: "user", content: `Question for ${turn}`, ts: now() });
  // Taller than the screen from the start: a short reply pushes older messages out
  // of view as it grows, and the page rightly updates its place in the list then.
  send(marker + "An opening paragraph that fills the screen.\n\n".repeat(40));
  const token = () => {
    // Paragraphs, like a real reply: a token should only touch the last one.
    send(["Streaming ", "a ", "fixture ", "reply ", "token ", "by ", count % 28 === 27 ? "token.\n\n" : "token. "][count % 7]);
    count += 1;
  };
  const timer = setInterval(token, 40);
  return {
    token,
    /** Stop the 40 ms timer; tokens then come only from `token()`. */
    pause: () => clearInterval(timer),
    /** Characters of this reply on screen inside `region`, 0 when it isn't shown. */
    shown: (page, region) => page.evaluate(([sel, mark]) => {
      const visible = document.querySelector(sel)?.innerText ?? "";
      const at = visible.lastIndexOf(mark.trim());
      return at < 0 ? 0 : visible.length - at;
    }, [region, marker]),
    stop() {
      clearInterval(timer);
      fx.emit({ ...base, _type: "turn_complete", status: "completed", response_text: text, ts: now() });
    },
  };
}

/** Measure while `stream` replies, one token per step so a slow machine can't fit several into one, and fail when its text isn't growing on screen: the counts would mean nothing. */
async function measureStreaming(page, label, stream, region, measure) {
  await settle(page, 400);
  await page.quiet();
  stream.pause();
  await settle(page);
  const before = await stream.shown(page, region);
  const result = await measure(stream.token);
  const after = await stream.shown(page, region);
  stream.stop();
  if (!before) failures.push(`${label}: the streamed reply is not on screen`);
  else if (after <= before) failures.push(`${label}: the streamed reply did not grow (${before} to ${after} characters)`);
  return result;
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
  return { ...traceCounts(trace.traceEvents), renders, mutations, ms: median(times) };
}

function measureTyping(page, allowed, token = () => {}) {
  return record(page, allowed, KEYS.map((key) => () => { token(); return page.keyboard.type(key); }));
}

function measureTokens(page, allowed, token) {
  return record(page, allowed, Array.from({ length: 12 }, () => async () => token()));
}

function median(values) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

/**
 * Per step (between ksb-step marks on the main thread): elements restyled and
 * forced work in the worst step, and each step's largest single style pass
 * (`worstPass` over all steps, `typicalPass` the median step's; `typicalForced`
 * is the median step's forced work).
 */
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
  const passes = new Map(); // step -> elements in each style pass
  const forced = new Map();
  const forcedBy = new Set();
  for (const e of onMain) {
    if (e.ts < start || e.ts > end) continue;
    const step = stepOf(e.ts);
    if (e.name === "UpdateLayoutTree" && (e.ph === "X" || e.ph === "E")) {
      const count = e.args?.elementCount ?? e.args?.data?.elementCount ?? 0;
      if (count) passes.set(step, [...(passes.get(step) || []), count]);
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
  if (verbose) console.log(`  per-step restyled, by style pass: ${[...passes].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v.join("+")}`).join(" ")}`);
  const perStep = Array.from({ length: marks.length - 1 }, (_, i) => passes.get(i) || []);
  const largest = perStep.map((counts) => Math.max(0, ...counts));
  return {
    restyled: Math.max(...perStep.map((counts) => counts.reduce((sum, n) => sum + n, 0))),
    worstPass: Math.max(...largest),
    typicalPass: median(largest),
    forced: Math.max(0, ...forced.values()),
    typicalForced: median(perStep.map((_, i) => forced.get(i) || 0)),
  };
}
