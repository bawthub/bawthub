#!/usr/bin/env node
// Soak: does the app slow down the longer it stays open? (TASK-3863)
// Long histories, several bots working at once, repeated chat switches; measures
// a keystroke and a chat switch fresh and again after each round.
// Run: node scripts/keystroke-budget/soak.mjs [--rounds 4] [--seconds 20] [--mobile] [--cpu 4] [--profile out.json]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { extname, join } from "node:path";
import { createServer } from "vite";
import { chromium, webkit } from "playwright-core";
import { BOTS, USER, createFixtureBackend } from "./fixtures.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const ROUNDS = Number(opt("rounds", 4));
const SECONDS = Number(opt("seconds", 20));
const CPU = Number(opt("cpu", 1));
const MOBILE = args.includes("--mobile");
for (const n of ["delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa", "lambda"]) {
  BOTS.push({ slug: n, name: n[0].toUpperCase() + n.slice(1), color: "#8899aa", agent_backend: "claude-code", tags: ["coder"], aliases: [] });
}
const LONG = "Here is what I checked, with the reasons and the files.\n\n- **First** item with `code`\n- second item\n\n```ts\nexport const total = (rows: number[]) => rows.reduce((a, b) => a + b, 0);\n```\n\n".repeat(4);
const HISTORY = opt("history", null); // folder of recorded <bot>.json and <bot>-tools.json replies
const stored = (bot, suffix = "") => (HISTORY && existsSync(join(HISTORY, `${bot}${suffix}.json`)) ? JSON.parse(readFileSync(join(HISTORY, `${bot}${suffix}.json`), "utf8").replaceAll('"nick"', `"${USER}"`)) : null);
const json = (flag) => (opt(flag, null) ? JSON.parse(readFileSync(opt(flag, null), "utf8")) : null);
const PREFS = json("prefs"), CHIPS = json("chips"); // saved preferences and tool-card colors to run with
const fx = createFixtureBackend({
  ...(PREFS ? { "GET /api/preferences": () => PREFS } : {}),
  ...(CHIPS ? { "GET /api/preferences/tool-chip-colors": () => CHIPS } : {}),
  "GET /api/chat/tool-calls": (q) => (args.includes("--no-tools") ? null : stored(q.get("botId"), "-tools")) ?? { events: [] },
  "GET /api/chat/history": (q) => {
    const bot = q.get("botId") || q.get("bot_id") || "alpha";
    const real = stored(bot);
    if (real) { const n = Number(q.get("limit") ?? 120); return { ...real, messages: real.messages.slice(-n) }; }
    const now = Math.floor(Date.now() / 1000);
    const messages = Array.from({ length: 80 }, (_, i) => ({
      id: `${bot}-m${i}`, role: i % 2 ? "assistant" : "user", content: i % 2 ? `soak-${bot}-reply ${LONG}` : `soak-${bot}-question ${i}`, timestamp: now - (80 - i) * 60,
      author: i % 2 ? { entity_type: "bot", entity_id: bot, display_name: bot, status: "canonical" } : { entity_type: "user", entity_id: USER, display_name: "Test User", status: "canonical" },
    }));
    return { messages, has_more: false, oldest_timestamp: messages[0].timestamp };
  },
});
const DIST = opt("dist", null); // a production build to test instead of the dev server
const REPLAY = opt("replay", null); // recorded [ms, bot, event] list to play at its own pace
const recorded = REPLAY ? JSON.parse(readFileSync(REPLAY, "utf8")) : [];
for (const slug of new Set(recorded.map((r) => r[1]))) if (!BOTS.some((b) => b.slug === slug) && slug !== "config") BOTS.push({ slug, name: slug, color: "#8899aa", agent_backend: "claude-code", tags: ["coder"], aliases: [] });
const server = await createServer({ configFile: "vite.config.ts", plugins: [fx.plugin], server: { port: 0, host: "127.0.0.1", middlewareMode: !!DIST }, appType: DIST ? "custom" : "spa", logLevel: "error" });
let origin;
if (DIST) {
  const MIME = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".woff2": "font/woff2" };
  const http = createHttp((req, res) => {
    if (req.url.startsWith("/api/")) return server.middlewares(req, res);
    const file = join(DIST, decodeURIComponent(new URL(req.url, "http://x").pathname));
    const hit = extname(file) && existsSync(file);
    if (extname(file) && !hit) { res.statusCode = 404; return res.end(); }
    res.setHeader("content-type", MIME[hit ? extname(file) : ".html"] ?? "application/octet-stream");
    res.end(readFileSync(hit ? file : join(DIST, "index.html")));
  });
  await new Promise((r) => http.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${http.address().port}`;
} else { await server.listen(); origin = `http://127.0.0.1:${server.httpServer.address().port}`; }
const WEBKIT = args.includes("--webkit");
const browser = WEBKIT ? await webkit.launch() : await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", args: ["--no-sandbox", "--disable-dev-shm-usage", "--autofill-server-url=http://127.0.0.1:9/"] });
const context = await browser.newContext(MOBILE ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1600, height: 1000 } });
const page = await context.newPage();
await page.addInitScript(() => {
  const c = { intervals: new Set(), listeners: 0, observers: 0, raf: 0, commits: 0, sources: 0 };
  window.__soak = c;
  const si = window.setInterval, ci = window.clearInterval;
  window.setInterval = (...a) => { const id = si(...a); c.intervals.add(id); return id; };
  window.clearInterval = (id) => { c.intervals.delete(id); ci(id); };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (f) => { c.raf++; return raf(f); };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, renderers: new Map(), inject() { return 1; }, onCommitFiberRoot() { c.commits++; }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, checkDCE() {} };
});
await page.route(/^https?:\/\/(?!127\.0\.0\.1:\d+\/(?!v1\/))/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
const errors = [];
const requests = new Map();
if (args.includes("--detail")) page.on("response", async (r) => { const u = new URL(r.url()); if (/history|tool-calls/.test(u.pathname)) console.log(`    ${u.pathname}${u.search.slice(0, 120)} ${((await r.body().catch(() => "")).length / 1024).toFixed(0)}KB`); });
page.on("request", (r) => { const k = `${r.method()} ${new URL(r.url()).pathname}`; requests.set(k, (requests.get(k) || 0) + 1); });
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`${origin}/chat/alpha${args.includes("--lite") ? "?lite=1" : ""}`);
const textarea = () => page.locator("textarea[data-chat-composer]").first();
await textarea().waitFor({ timeout: 90_000 });
await page.waitForTimeout(6000);
await textarea().waitFor();
const cdp = WEBKIT ? null : await context.newCDPSession(page);
await cdp?.send("Performance.enable");
if (CPU > 1) await cdp?.send("Emulation.setCPUThrottlingRate", { rate: CPU });
const metrics = async () => !cdp ? { TaskDuration: 0, ScriptDuration: 0, RecalcStyleDuration: 0, LayoutDuration: 0, Nodes: 0, JSEventListeners: 0, JSHeapUsedSize: 0 } : Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
const pct = (xs, p) => Math.round([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]);

// --- load: bots working, the way llm-bawt reports it -------------------------
let seq = 0;
const live = new Map();
const DRAFT = Number(opt("draft", 0)); // characters each bot's command grows to, 0 = no drafts
const drafts = new Map();
/** A command being written: the whole text so far, ten times a second, as the bridges send it. */
function writeCommand(bot) {
  let d = drafts.get(bot);
  if (!d) { drafts.set(bot, d = { id: `soak-draft-${++seq}`, n: 0 }); }
  const t = live.get(bot);
  if (!t) return;
  d.n++;
  const size = Math.min(DRAFT, d.n * Math.max(4, DRAFT / 60));
  const base = { _type: "tool_event", event: "tool_start", turn_id: t.id, trigger_message_id: `${t.id}-ask`, bot_id: bot, user_id: USER, tool_name: "Bash", call_id: d.id, tool_use_id: d.id, iteration: 1, provider: "claude-code", ts: Date.now() / 1000 };
  const args = { command: "echo example line of a script\n".repeat(Math.ceil(DRAFT / 30)).slice(0, size) };
  if (size < DRAFT) return fx.emit({ ...base, pending: true, args_seq: d.n, arguments: args });
  fx.emit({ ...base, arguments: args });
  fx.emit({ ...base, event: "tool_end", result: "ok", is_error: false });
  drafts.delete(bot);
}
function work(bot) {
  if (DRAFT) writeCommand(bot);
  const ts = Date.now() / 1000;
  let t = live.get(bot);
  if (!t) {
    const id = `soak-${bot}-${++seq}`;
    t = { id, n: 0, call: 0, text: "" };
    live.set(bot, t);
    fx.emit({ _type: "turn_start", turn_id: id, trigger_message_id: `${id}-ask`, assistant_message_id: `${id}-reply`, bot_id: bot, user_id: USER, role: "user", content: `Task ${id}`, ts });
  }
  const base = { turn_id: t.id, trigger_message_id: `${t.id}-ask`, assistant_message_id: `${t.id}-reply`, bot_id: bot, user_id: USER, ts };
  t.n++;
  if (t.n % 8 === 0) {
    const call = `${t.id}-c${++t.call}`;
    const tool = { ...base, _type: "tool_event", tool_name: "Bash", call_id: call, tool_use_id: call, iteration: t.call, provider: "claude-code" };
    fx.emit({ ...tool, event: "tool_start", arguments: { command: `echo ${t.call}` } });
    fx.emit({ ...tool, event: "tool_end", result: "ok\n".repeat(40), is_error: false });
  } else {
    const delta = "Some words of a reply. ";
    fx.emit({ ...base, _type: "text_delta", delta, text_offset: t.text.length });
    t.text += delta;
  }
  if (t.n > 120) {
    fx.emit({ ...base, _type: "turn_complete", status: "completed", response_text: t.text });
    live.delete(bot);
  }
}
const busy = BOTS.slice(0, 6).map((b) => b.slug);
const load = setInterval(() => (args.includes("--onscreen") ? busy.filter((b) => page.url().includes(`/chat/${b}`)) : busy).forEach(work), 100);
const quiet = args.includes("--quiet") || recorded.length > 0;
const SPEED = Number(opt("speed", 1));
const skip = args.includes("--no-drafts") ? (e) => e.pending : args.includes("--onscreen") ? (e) => (e.pending || /delta|tool_event/.test(e._type)) && e.bot_id && !page.url().includes(`/chat/${e.bot_id}`) : () => false;
function replay(from = 0) {
  if (!recorded.length || args.includes("--no-replay")) return;
  const t0 = Date.now(), first = recorded[0][0];
  let i = from;
  setInterval(() => {
    while (i < recorded.length && (recorded[i][0] - first) / SPEED <= Date.now() - t0) { const e = recorded[i++][2]; if (!skip(e)) fx.emit({ ...e, ...(e.user_id ? { user_id: USER } : {}) }); }
  }, 20);
}
if (quiet) clearInterval(load);

async function switchTo(bot) {
  return page.evaluate(async (slug) => {
    const list = () => [...document.querySelectorAll('[aria-label="Conversation messages"]')].map((el) => el.textContent.slice(0, 4000)).join();
    const before = list();
    const link = document.querySelector(`[data-app-bot-rail] [data-bot-slug="${slug}"] button, [data-bot-slug="${slug}"] button`);
    const t0 = performance.now();
    if (link) link.click(); else { history.pushState(null, "", `/chat/${slug}`); dispatchEvent(new PopStateEvent("popstate")); }
    while (performance.now() - t0 < 8000) {
      await new Promise((r) => requestAnimationFrame(r));
      const now = list();
      if (now.includes(`soak-${slug}-`) || (now !== before && now.length > 200 && location.pathname.endsWith(`/${slug}`) && !now.includes("soak-"))) break;
    }
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    return { ms: performance.now() - t0, via: link ? "tap" : "route" };
  }, bot);
}
async function measure(label) {
  const switches = [];
  let via;
  for (const b of recorded.length ? (HISTORY ? ["byte", "rivet", "vex", "nova", "snark"] : ["beta", "rivet", "alpha", "nova", "snark"]) : ["beta", "delta", "alpha", "kappa", "alpha"]) { const r = await switchTo(b); switches.push(r.ms); if (args.includes("--detail")) console.log(`  ${label} ${b} ${Math.round(r.ms)}ms dom ${await page.evaluate(() => document.querySelectorAll("*").length)}`); via = r.via; await page.waitForTimeout(400); }
  await textarea().click();
  await page.evaluate(() => {
    window.__keys = [];
    window.__onKey ??= document.addEventListener("keydown", () => { const t = performance.now(); requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => window.__keys.push(performance.now() - t); c.port2.postMessage(0); }); }, true) ?? 1;
  });
  const before = await metrics(); const c0 = await page.evaluate(() => ({ commits: window.__soak.commits, raf: window.__soak.raf }));
  for (const k of "the quick brown fox jumps") await page.keyboard.type(k, { delay: 60 });
  await page.waitForTimeout(300);
  const after = await metrics();
  if (args.includes("--detail")) console.log("  state", await page.evaluate(() => { const count = (q) => document.querySelectorAll(q).length; const policies = {}; for (const c of document.querySelectorAll(".tool-card")) { const k = c.dataset.toolLayoutPolicy; policies[k] = (policies[k] || 0) + 1; } return JSON.stringify({ policies, open: count('[data-tool-expanded="true"]'), masks: count("[data-pane-mask]"), clear: document.documentElement.hasAttribute("data-tool-pane-clear"), canvas: count("canvas"), animations: document.getAnimations().filter((a) => a.playState === "running").length }); }));
  const s = await page.evaluate(() => ({ keys: window.__keys, dom: document.querySelectorAll("*").length, intervals: window.__soak.intervals.size, commits: window.__soak.commits, raf: window.__soak.raf }));
  await textarea().fill("");
  console.log(`${label.padEnd(10)} key p50/p95 ${pct(s.keys, .5)}/${pct(s.keys, .95)}ms  switch(${via}) p50/max ${pct(switches, .5)}/${pct(switches, 1)}ms  task ${(after.TaskDuration - before.TaskDuration).toFixed(2)}s script ${(after.ScriptDuration - before.ScriptDuration).toFixed(2)}s style ${(after.RecalcStyleDuration - before.RecalcStyleDuration).toFixed(2)}s layout ${(after.LayoutDuration - before.LayoutDuration).toFixed(2)}s  commits ${s.commits - c0.commits} raf ${s.raf - c0.raf}  dom ${s.dom} nodes ${after.Nodes} listeners ${after.JSEventListeners} heap ${Math.round(after.JSHeapUsedSize / 1e6)}MB intervals ${s.intervals} streams ${fx.streamCount()}`);
}
// --idle SECONDS: what the open page costs per minute with nobody touching it.
const IDLE = Number(opt("idle", 0));
if (IDLE) {
  const { readdirSync } = await import("node:fs");
  /** CPU seconds used so far by the browser's processes, drawing included. */
  const cpu = () => {
    const procs = new Map();
    for (const pid of readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
      try { const s = readFileSync(`/proc/${pid}/stat`, "utf8"), f = s.slice(s.lastIndexOf(")") + 2).split(" "); procs.set(+pid, { parent: +f[1], used: (+f[11] + +f[12]) / 100, name: s.slice(s.indexOf("(") + 1, s.lastIndexOf(")")) }); } catch { /* it ended */ }
    }
    const mine = (pid) => { for (let p = procs.get(pid)?.parent; p > 1; p = procs.get(p)?.parent) if (p === process.pid) return true; return false; };
    let sum = 0; for (const [pid, p] of procs) if (mine(pid)) sum += p.used;
    return sum;
  };
  // --visit PATH: open another page first (--stay measures it instead of the chat).
  const go = (path) => page.evaluate((to) => { history.pushState(null, "", to); dispatchEvent(new PopStateEvent("popstate")); }, path);
  const where = async (when) => console.log(`  ${when} ${page.url().replace(origin, "")}: ${await page.evaluate(() => document.querySelectorAll("canvas").length)} canvas`);
  if (opt("visit", null)) {
    await go(opt("visit", null));
    await page.waitForSelector("[data-avatar-canvas] canvas", { timeout: 40_000 }).catch(() => {});
    await page.waitForTimeout(8000);
    await where("visited");
    if (!args.includes("--stay")) await go(`/chat/${opt("only", "alpha")}`);
  } else if (opt("only", null)) await switchTo(opt("only", null));
  let bytes = 0, events = 0;
  const emit = fx.emit; fx.emit = (e) => { bytes += JSON.stringify(e).length; events++; emit(e); };
  replay();
  await page.waitForTimeout(Number(opt("settle", 35)) * 1000); // looping animations pause after 30 s
  await page.evaluate(() => {
    window.__wide = {};
    const watch = (el, name) => el && new MutationObserver((list) => { for (const m of list) { const now = m.target.getAttribute(m.attributeName) ?? ""; const was = m.oldValue ?? ""; if (now === was) continue; const vars = (s) => new Map(s.split(";").map((x) => x.split(":").map((y) => y.trim())).filter((x) => x[0]).map(([k, v]) => [k, v])); const a = vars(was), b = vars(now); const keys = m.attributeName === "style" ? [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)) : [m.attributeName]; for (const k of keys) { const id = `${name} ${k}`; window.__wide[id] = (window.__wide[id] || 0) + 1; } } }).observe(el, { attributes: true, attributeOldValue: true });
    watch(document.documentElement, "html"); watch(document.body, "body"); watch(document.querySelector(".chat-history-pane"), "pane");
  });
  const state = () => page.evaluate(() => ({ commits: window.__soak.commits, raf: window.__soak.raf }));
  const m0 = await metrics(), s0 = await state(), c0 = cpu(), b0 = bytes, e0 = events, t0 = Date.now();
  await page.waitForTimeout(IDLE * 1000);
  const m1 = await metrics(), s1 = await state(), per = 60_000 / (Date.now() - t0), used = cpu() - c0;
  const main = (k) => ((m1[k] - m0[k]) * per).toFixed(2);
  console.log(`idle per minute: browser CPU ${(used * per).toFixed(1)}s  page task ${main("TaskDuration")}s script ${main("ScriptDuration")} style ${main("RecalcStyleDuration")} layout ${main("LayoutDuration")}  commits ${Math.round((s1.commits - s0.commits) * per)} raf ${Math.round((s1.raf - s0.raf) * per)}  stream ${Math.round((events - e0) * per)} events ${((bytes - b0) * per / 1e6).toFixed(2)}MB`);
  await where("measured on");
  console.log("  page-wide changes:", JSON.stringify(await page.evaluate(() => window.__wide)));
  console.log("  running animations:", JSON.stringify(await page.evaluate(() => { const n = {}; for (const a of document.getAnimations()) if (a.playState === "running") { const t = a.effect?.target, k = `${a.animationName ?? a.transitionProperty} ${String(t?.className?.baseVal ?? t?.className ?? "").slice(0, 60)}`; n[k] = (n[k] || 0) + 1; } return n; })));
  if (!WEBKIT) {
    await browser.startTracing(page, { categories: ["disabled-by-default-devtools.timeline.frame", "devtools.timeline.frame", "devtools.timeline"] });
    await page.waitForTimeout(10_000);
    const events = JSON.parse((await browser.stopTracing()).toString()).traceEvents, n = {};
    for (const e of events) if (/^(DrawFrame|Paint|FireAnimationFrame|TimerFire|EventDispatch|UpdateLayoutTree)$/.test(e.name)) n[e.name] = (n[e.name] || 0) + 1;
    console.log("  in 10 s:", JSON.stringify(n));
  }
  // --shot PREFIX: the idle page on two clock beats, then again after a touch.
  if (opt("shot", null)) {
    const shot = (name) => page.screenshot({ path: `${opt("shot", null)}-${name}.png` });
    await shot("idle-1"); await page.waitForTimeout(1000); await shot("idle-2");
    await page.keyboard.press("Shift"); await page.waitForTimeout(700); await shot("touched");
  }
  await browser.close();
  await server.close();
  process.exit(0);
}
await measure("fresh");
replay();
for (let r = 1; r <= ROUNDS; r++) {
  const until = Date.now() + SECONDS * 1000;
  while (Date.now() < until) { for (const b of HISTORY ? BOTS.filter((x) => stored(x.slug)) : BOTS) { await switchTo(b.slug); await page.waitForTimeout(500); } }
  await measure(`round ${r}`);
}
// --only BOT: profile switches between one chat and an empty one, with where the time goes.
const ONLY = opt("only", null);
if (ONLY && cdp && !args.includes("--typing")) {
  const total = [];
  await cdp.send("Profiler.enable"); await cdp.send("Profiler.start");
  const m0 = await metrics();
  for (let i = 0; i < 6; i++) { await switchTo("alpha"); await page.waitForTimeout(400); total.push((await switchTo(ONLY)).ms); await page.waitForTimeout(600); }
  const m1 = await metrics();
  const { profile } = await cdp.send("Profiler.stop");
  const d = (k) => Math.round((m1[k] - m0[k]) * 1000 / 6);
  console.log(`only ${ONLY}: switch ${total.map(Math.round)} per switch: task ${d("TaskDuration")} script ${d("ScriptDuration")} style ${d("RecalcStyleDuration")} layout ${d("LayoutDuration")}ms`);
  console.log(await page.evaluate(() => { const n = {}; for (const e of document.querySelectorAll('[aria-label="Conversation messages"] *')) { const k = e.tagName.toLowerCase(); n[k] = (n[k] || 0) + 1; } return JSON.stringify({ cards: document.querySelectorAll(".tool-card").length, open: document.querySelectorAll('[data-tool-expanded="true"]').length, svgInButtons: document.querySelectorAll(".tool-card button svg").length, sample: document.querySelector(".tool-card")?.outerHTML.slice(0, 5000), ...n }); }));
  const by = new Map(), byId = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples.forEach((id, i) => { const f = byId.get(id).callFrame, k = `${f.functionName || "(anon)"} ${f.url.replace(/^.*\//, "")}:${f.lineNumber + 1}`; by.set(k, (by.get(k) || 0) + profile.timeDeltas[i] / 6000); });
  for (const [k, v] of [...by].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${v.toFixed(1).padStart(6)}ms ${k}`);
}
// --restyle: what one changed layout value costs at each level of the page.
if (args.includes("--restyle")) {
  if (ONLY) await switchTo(ONLY);
  await page.waitForTimeout(1500);
  console.log("restyle", JSON.stringify(await page.evaluate(() => {
    const targets = { html: document.documentElement, body: document.body, pane: document.querySelector(".chat-history-pane"), strip: document.querySelector(".bot-rail-scroll") };
    const probe = [...document.querySelectorAll(".tool-card span")].at(-1) ?? document.body;
    const cost = (el, change) => { const t = []; for (let i = 0; i < 15; i++) { void getComputedStyle(probe).color; void document.body.offsetHeight; const a = performance.now(); change(el, i); void getComputedStyle(probe).color; void document.body.offsetHeight; t.push(performance.now() - a); } change(el, null); return +t.sort((a, b) => a - b)[7].toFixed(1); };
    const out = { dom: document.querySelectorAll("*").length };
    for (const [k, el] of Object.entries(targets)) if (el) for (const v of ["--app-bot-rail-max", "--event-row-offset", "--unshielded"]) out[`${k} ${v}`] = cost(el, (e, i) => (i === null ? e.style.removeProperty(v) : e.style.setProperty(v, `${500 + i}px`)));
    out["html ops-row"] = cost(document.documentElement, (e, i) => e.toggleAttribute("data-ops-row-shown", i !== null && i % 2 === 0));
    return out;
  })));
}
// --lines: keystrokes that add a line to the composer, against ones that do not.
if (args.includes("--lines")) {
  if (ONLY) await switchTo(ONLY);
  await page.waitForTimeout(1500);
  await textarea().click();
  await page.evaluate(() => { window.__h = []; const box = document.querySelector("textarea[data-chat-composer]"); let last = box.offsetHeight; document.addEventListener("keydown", () => { const t = performance.now(); requestAnimationFrame(() => setTimeout(() => { const ms = performance.now() - t, h = box.offsetHeight; window.__h.push([Math.round(ms), h !== last]); last = h; })); }, true); });
  for (let i = 0; i < 4; i++) { for (const k of "one more line of text") await page.keyboard.type(k, { delay: 70 }); await page.keyboard.press("Shift+Enter"); await page.waitForTimeout(250); }
  const seen = await page.evaluate(() => window.__h);
  console.log(`lines: grew ${JSON.stringify(seen.filter((x) => x[1]).map((x) => x[0]))} others max ${Math.max(...seen.filter((x) => !x[1]).map((x) => x[0]))}ms p50 ${pct(seen.filter((x) => !x[1]).map((x) => x[0]), .5)}ms`);
  await textarea().fill("");
}
// --typing N: N bursts of typing in the open chat while the other bots work.
const TYPING = Number(opt("typing", 0));
if (TYPING) {
  if (ONLY) await switchTo(ONLY);
  await page.waitForTimeout(1500);
  const TRACE = opt("trace", null); // write a Chrome trace of the typing
  if (TRACE) await browser.startTracing(page, { path: TRACE, categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.stack", "disabled-by-default-devtools.timeline.invalidationTracking", "blink.user_timing"] });
  else { await cdp?.send("Profiler.enable"); await cdp?.send("Profiler.start"); }
  // Changes above the message rows, with how long the page took to draw afterwards.
  if (args.includes("--detail")) await page.evaluate(() => {
    window.__above = [];
    new MutationObserver((list) => {
      const rows = document.querySelector(".chat-transcript-rows, [data-chat-natural-content]");
      const t = performance.now(), what = new Set();
      for (const m of list) if (m.target.contains?.(rows)) what.add(`${m.target.tagName}.${String(m.target.className).slice(0, 40)} ${m.type} ${m.attributeName ?? [...m.addedNodes, ...m.removedNodes].map((n) => `${n.nodeName}.${String(n.className ?? "").slice(0, 40)}`)} ${m.attributeName ? String(m.target.getAttribute(m.attributeName)).slice(-160) : ""}`);
      const n = list.length;
      requestAnimationFrame(() => setTimeout(() => { const ms = Math.round(performance.now() - t); if (ms > 45) window.__above.push({ ms, n, what: [...what], other: [...new Set(list.map((m) => `${m.target.nodeName}.${String(m.target.className?.baseVal ?? m.target.className ?? "").slice(0, 50)} ${m.type}`))].slice(0, 8) }); }));
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  for (let i = 1; i <= TYPING; i++) {
    await page.evaluate(() => { window.__keys = []; });
    const m0 = await metrics();
    await textarea().click();
    for (const k of "the quick brown fox jumps over the lazy dog ") await page.keyboard.type(k, { delay: 60 });
    await page.waitForTimeout(300);
    const m1 = await metrics(), keys = await page.evaluate(() => window.__keys);
    const d = (k) => Math.round((m1[k] - m0[k]) * 1000);
    console.log(`typing ${i} key p50/p95/max ${pct(keys, .5)}/${pct(keys, .95)}/${pct(keys, 1)}ms task ${d("TaskDuration")} script ${d("ScriptDuration")} style ${d("RecalcStyleDuration")} layout ${d("LayoutDuration")}ms masks ${await page.evaluate(() => document.querySelectorAll("[data-pane-mask]").length)}`);
  }
  if (args.includes("--detail")) for (const e of await page.evaluate(() => window.__above.sort((a, b) => b.ms - a.ms).slice(0, 12))) console.log("  slow", JSON.stringify(e));
  if (TRACE) await browser.stopTracing();
  const { profile } = TRACE ? {} : (await cdp?.send("Profiler.stop")) ?? {};
  if (profile) {
    const by = new Map(), byId = new Map(profile.nodes.map((n) => [n.id, n]));
    profile.samples.forEach((id, i) => { const f = byId.get(id).callFrame, k = `${f.functionName || "(anon)"} ${f.url.replace(/^.*\//, "")}:${f.lineNumber + 1}`; by.set(k, (by.get(k) || 0) + profile.timeDeltas[i] / 1000 / TYPING); });
    for (const [k, v] of [...by].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`  ${v.toFixed(1).padStart(6)}ms ${k}`);
  }
  await textarea().fill("");
}
const out = opt("profile", null);
if (out && cdp) {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.start");
  requests.clear();
  const p0 = Date.now();
  await measure("profiled");
  console.log(`  requests in ${((Date.now() - p0) / 1000).toFixed(0)}s:`, [...requests].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `${n} ${k}`).join(", "));
  await page.waitForTimeout(100);
  const { profile } = await cdp.send("Profiler.stop");
  writeFileSync(out, JSON.stringify(profile));
  const self = new Map(); const dt = profile.timeDeltas; const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples.forEach((id, i) => { const f = byId.get(id).callFrame; const k = `${f.functionName || "(anon)"} ${f.url.replace(/^.*\/(src|node_modules)\//, "$1/").replace(/\?.*/, "")}:${f.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + dt[i] / 1000); });
  const parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const hot = [...self].filter(([k]) => !k.startsWith("(")).sort((a, b) => b[1] - a[1])[0]?.[0];
  const name = (id) => { const f = byId.get(id).callFrame; return `${f.functionName || "(anon)"} ${f.url.replace(/^.*\//, "")}:${f.lineNumber + 1}`; };
  const stacks = new Map();
  profile.samples.forEach((id, i) => { const st = []; for (let n = id; n && st.length < 14; n = parent.get(n)) st.push(name(n)); if (!hot || st[0].split(" ")[0] !== hot.split(" ")[0]) return; const k = st.join("\n      < "); stacks.set(k, (stacks.get(k) || 0) + dt[i] / 1000); });
  for (const [k, v] of [...stacks].sort((a, b) => b[1] - a[1]).slice(0, 2)) console.log(`  stack ${v.toFixed(0)}ms ${k}`);
  for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`  ${v.toFixed(0).padStart(6)}ms ${k}`);
}
if (errors.length) console.log("page errors:", [...new Set(errors)].slice(0, 5));
clearInterval(load);
await browser.close();
await server.close();
process.exit(0);
