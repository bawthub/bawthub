#!/usr/bin/env node
// Measures what a streaming tool command costs the page (TASK-3759).
//
// Runs the real app on fixture data: a long history with many tool calls and a
// live turn with 60 finished calls, then several large Bash, Write and Edit calls
// whose commands fill in the way the backend sends them (the whole partial
// command, about ten times a second). Reports main-thread work, long tasks and
// frame gaps, with the drafts and again with only the finished commands, so the
// difference is the cost of the drafts. Informational: timings move with
// machine load. The pass/fail check is `draft isolation` in run.mjs.
//
// Run: node scripts/keystroke-budget/draftStreamBench.mjs [--renders | --profile]
// --renders lists the components that rendered per draft (its own pass,
// because the probes cost time). --profile prints the most expensive functions.

import { createServer } from "vite";
import { chromium } from "playwright-core";
import { createFixtureBackend, USER } from "./fixtures.mjs";
import { installProbes } from "./instrument.mjs";

const TURNS = 40;
const CALLS_PER_TURN = 8;
const LIVE_CALLS = 60;
const DRAFT_MS = 100;
const DRAFTS = 24;
const CHARS_PER_DRAFT = 500;
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = Math.floor(Date.now() / 1000);
const LINE = "const total = rows.filter((row) => row.id !== 42).map((row) => `${row.name}: \"${row.value}\"`); // sum\n";
const SOURCE = LINE.repeat(Math.ceil((DRAFTS * CHARS_PER_DRAFT) / LINE.length));
const OUTPUT = "src/app/example.ts:12: export function total(rows: number[]): number {\n".repeat(8);

const messages = Array.from({ length: TURNS * 2 }, (_, i) => ({
  id: uuid(i + 1),
  role: i % 2 ? "assistant" : "user",
  content: i % 2 ? `Done with step ${i}.\n\n- first item\n- second item with \`code\`` : `Please do step ${i}.`,
  timestamp: now - (TURNS * 2 - i) * 60,
  author: i % 2
    ? { entity_type: "bot", entity_id: "alpha", display_name: "Alpha", status: "canonical" }
    : { entity_type: "user", entity_id: USER, display_name: "Test User", status: "canonical" },
}));
const ASK = uuid(9999); // the message the live turn answers
messages.push({ ...messages.at(-2), id: ASK, content: "Please write the example file.", timestamp: now - 5 });
const events = Array.from({ length: TURNS }, (_, turn) => ({
  turn_id: `old-${turn}`, turn_ended_at: new Date((now - 60) * 1000).toISOString(),
  created_at: new Date((now - (TURNS - turn) * 120) * 1000).toISOString(),
  bot_id: "alpha", user_id: USER, message_id: uuid(turn * 2 + 1), message_role: "user",
  tool_calls: Array.from({ length: CALLS_PER_TURN }, (_, i) => ({
    id: `old-${turn}-${i}`, tool_use_id: `old-use-${turn}-${i}`, call_index: i, index: i, iteration: i + 1,
    name: "Bash", tool_name: "Bash", arguments: { command: `grep -rn total src/${turn}/${i}`, description: "Search the code" }, result: OUTPUT, duration_ms: 400,
  })),
}));

const fx = createFixtureBackend({
  "GET /api/chat/history": (q) => (q.get("botId") || q.get("bot_id") || "alpha") === "alpha"
    ? { messages, has_more: false, oldest_timestamp: messages[0].timestamp } : { messages: [], has_more: false },
  "GET /api/chat/tool-calls": () => ({ events }),
});
const server = await createServer({
  configFile: "vite.config.ts", plugins: [fx.plugin],
  server: { port: 0, host: "127.0.0.1", strictPort: false }, logLevel: "error",
});
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", args: ["--no-sandbox", "--disable-dev-shm-usage", "--autofill-server-url=http://127.0.0.1:9/"],
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let seq = 0;
let offset = 0;

/** A line of reply text, so the calls sit between paragraphs as in a real turn. */
function say(turn, delta) {
  fx.emit({ _type: "text_delta", turn_id: turn, bot_id: "alpha", user_id: USER, delta, text_offset: offset, ts: Date.now() / 1000 });
  offset += delta.length;
}

const toolEvent = (turn, id, name, rest) => ({
  _type: "tool_event", turn_id: turn, trigger_message_id: ASK, bot_id: "alpha", user_id: USER, text_offset: offset, tool_name: name,
  call_id: id, tool_use_id: `use-${id}`, iteration: ++seq, provider: "claude-code", ts: Date.now() / 1000, ...rest,
});
const argsFor = (name, text) => name === "Bash"
  ? { command: `cat > /tmp/example.ts <<'DONE'\n${text}`, description: "Write the example" }
  : name === "Write" ? { file_path: "/tmp/example.ts", content: text }
  : { file_path: "/tmp/example.ts", old_string: SOURCE.slice(0, 3000), new_string: text };

async function streamCalls(page, turn, drafts) {
  const mark = (edge) => page.evaluate((e) => { window.__bench.windows.push([e, performance.now()]); }, edge);
  for (const name of ["Bash", "Write", "Edit", "Bash"]) {
    const id = `live-${++seq}`;
    say(turn, `Now the ${name} step.\n\n`);
    for (let i = 1; i <= DRAFTS; i++) {
      if (i === 3) await mark("from"); // the row and its card exist; from here on only refills arrive
      if (drafts) fx.emit(toolEvent(turn, id, name, { event: "tool_start", pending: true, args_seq: i, arguments: argsFor(name, SOURCE.slice(0, i * CHARS_PER_DRAFT)) }));
      await wait(DRAFT_MS);
    }
    await mark("to");
    fx.emit(toolEvent(turn, id, name, { event: "tool_start", arguments: argsFor(name, SOURCE) }));
    await wait(300);
    fx.emit(toolEvent(turn, id, name, { event: "tool_end", result: OUTPUT, is_error: false }));
    await wait(300);
  }
}

async function openTurn(page) {
  await page.goto(`${origin}/chat/alpha`);
  await page.locator("[data-composer-root] textarea[data-chat-composer]").first().waitFor({ timeout: 60_000 });
  await wait(4000);
  const turn = `bench-${++seq}`;
  fx.emit({ _type: "turn_start", turn_id: turn, bot_id: "alpha", user_id: USER, trigger_message_id: ASK, assistant_message_id: `${turn}-reply` });
  offset = 0;
  for (let i = 0; i < LIVE_CALLS; i++) {
    const id = `done-${++seq}`;
    if (i % 5 === 0) say(turn, `Checking part ${i} of the source.\n\n`);
    fx.emit(toolEvent(turn, id, "Bash", { event: "tool_start", arguments: { command: `grep -rn total src/${i}`, description: "Search the code" } }));
    fx.emit(toolEvent(turn, id, "Bash", { event: "tool_end", result: OUTPUT, is_error: false }));
  }
  await wait(3000);
  return turn;
}

async function measure({ width, cpu, drafts, renders, profile }) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  if (renders) await page.addInitScript(installProbes);
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:\d+\/(?!v1\/))/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  page.on("pageerror", (error) => console.log(`page error: ${error.message.slice(0, 300)}`));
  const turn = await openTurn(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  if (cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  await page.evaluate((probes) => {
    window.__bench = { tasks: [], windows: [], frames: [], shown: 0, on: true };
    new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__bench.tasks.push({ at: e.startTime, ms: Math.round(e.duration) }); }).observe({ entryTypes: ["longtask"] });
    let last = performance.now();
    const tick = (t) => { window.__bench.frames.push(t - last); last = t; if (window.__bench.on) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    if (probes) Object.assign(window.__ksb, { allowed: [], renders: [], mutations: [], commits: 0, recording: true });
  }, renders);
  const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  if (profile) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.start"); }
  const before = await metrics();
  let seenDraft = 0;
  const poll = drafts ? setInterval(() => page.evaluate(() => document.querySelector('[data-tool-status="pending"] pre')?.textContent.length ?? 0).then((n) => { if (n > 40) seenDraft++; }, () => {}), 500) : null;
  await streamCalls(page, turn, drafts);
  clearInterval(poll);
  const after = await metrics();
  if (profile) printProfile((await cdp.send("Profiler.stop")).profile);
  const result = await page.evaluate(() => {
    window.__bench.on = false;
    const { tasks: all, frames, windows } = window.__bench;
    const tasks = all.map((t) => t.ms);
    const refill = all.filter((t) => windows.some(([edge, from], i) => edge === "from" && t.at >= from && t.at < windows[i + 1][1])).map((t) => t.ms);
    const box = document.querySelector(".chat-transcript");
    frames.sort((a, b) => a - b);
    return {
      refillLongTasks: refill.length, refillLongest: Math.max(0, ...refill), longTasks: tasks.length, longest: Math.max(0, ...tasks), blockedMs: tasks.reduce((sum, t) => sum + t - 50, 0),
      frameP95: Math.round(frames[Math.floor(frames.length * 0.95)]), frameMax: Math.round(frames.at(-1)),
      slowFrames: `${frames.filter((f) => f > 34).length}/${frames.length}`,
      bottomGap: box ? Math.round(box.scrollHeight - box.scrollTop - box.clientHeight) : null,
      cards: document.querySelectorAll("[data-tool-status]").length,
      ...(window.__ksb ? { commits: window.__ksb.commits, renders: window.__ksb.renders } : {}),
    };
  });
  if (!result.cards) throw new Error("no tool cards on screen: the scenario measured nothing");
  const ms = (key) => Math.round((after[key] - before[key]) * 1000);
  Object.assign(result, { busyMs: ms("TaskDuration"), scriptMs: ms("ScriptDuration"), styleMs: ms("RecalcStyleDuration"), layoutMs: ms("LayoutDuration"), draftSeen: seenDraft });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${width}.png` });
  await context.close();
  return result;
}

/** Inclusive and self time per app function, from a CPU profile. */
function printProfile(profile) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const name = (n) => `${n.callFrame.functionName || "(anonymous)"} ${n.callFrame.url.replace(/^.*\/(src|deps)\//, "").replace(/\?.*/, "")}:${n.callFrame.lineNumber + 1}`;
  const self = new Map(), total = new Map();
  profile.samples.forEach((id, i) => {
    const ms = profile.timeDeltas[i] / 1000;
    const leaf = name(byId.get(id));
    self.set(leaf, (self.get(leaf) || 0) + ms);
    const seen = new Set();
    for (let at = id; at; at = parent.get(at)) seen.add(name(byId.get(at)));
    for (const key of seen) total.set(key, (total.get(key) || 0) + ms);
  });
  for (const [title, map] of [["self", self], ["inclusive", total]]) {
    console.log(`${title} ms:`);
    for (const [key, ms] of [...map].filter(([k]) => title === "self" || !k.includes("react")).sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`  ${Math.round(ms)} ${key}`);
  }
}

try {
  await measure({ width: 1440, cpu: 1, drafts: false }); // warm Vite's transforms
  if (process.argv.includes("--profile")) {
    await measure({ width: 1440, cpu: 1, drafts: true, profile: true });
  } else if (process.argv.includes("--renders")) {
    for (const drafts of [true, false]) {
      const { renders, commits } = await measure({ width: 1440, cpu: 1, drafts, renders: true });
      const counts = new Map();
      for (const r of renders) { const key = r.replace(/ at step \S+/, "").replace(/ \(.*?\)/, ""); counts.set(key, (counts.get(key) || 0) + 1); }
      console.log(`${drafts ? "drafts" : "no drafts"}: ${commits} commits, ${renders.length} renders`);
      for (const [key, n] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 45)) console.log(`  ${n} × ${key}`);
    }
  } else {
    for (const width of [1440, 390]) for (const cpu of [1, 4]) for (const drafts of [true, false]) {
      console.log(JSON.stringify({ width, cpu, drafts, ...(await measure({ width, cpu, drafts })) }));
    }
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(0);
