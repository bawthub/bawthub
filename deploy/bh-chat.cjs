"use strict";

// bh chat / bh jobs / bh status --service: talk to the installed tenant's
// llm-bawt API from inside its app container, so the app's key never
// leaves that container and calls reach the tenant bh selected.
const { execFile, spawn, spawnSync } = require("node:child_process");
const readline = require("node:readline");

const ADMISSION = ": llm-bawt-admission ";
const EXTENSION = ": llm-bawt-event ";
const QUEUED = new Set(["chat.completion.queued", "chat.completion.in_flight"]);
const TERMINAL = new Set(["DELIVERED", "FAILED", "CANCELLED", "UNRESOLVED"]);
const R = require("./bh-render.cjs");
const { trackTurnStatus } = require("./bh-turn-status.cjs");

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
if (!tty) R.setColorDepth(0);
const paint = (code, text) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text);
const dim = (t) => paint("2", t);
const warn = (t) => console.error(process.stderr.isTTY && !process.env.NO_COLOR ? `\x1b[33m${t}\x1b[0m` : t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class UsageError extends Error {}
// The reply in progress; Ctrl-C aborts it instead of killing bh.
let currentAbort = null;

// Runs inside the selected app container (whatever Docker context bh chose):
// reads the app's own key there, calls the API on the container's loopback,
// follows no redirects, and streams "STATUS\n" then the raw response body.
const PROXY = String.raw`
import json, sys, urllib.request as u
method, url, headers = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
with open("/run/llm-bawt-api-keys/app/api-key") as f:
    headers["X-LLM-Bawt-Key"] = f.read().strip()
class NoRedirect(u.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None
body = sys.stdin.buffer.read() or None
out = sys.stdout.buffer
try:
    res = u.build_opener(NoRedirect, u.ProxyHandler({})).open(u.Request(url, data=body, headers=headers, method=method))
except u.HTTPError as err:
    res = err
out.write(b"%d\n" % res.getcode()); out.flush()
while True:
    chunk = res.read1(65536) if hasattr(res, "read1") else res.read(65536)
    if not chunk:
        break
    out.write(chunk); out.flush()
`;

function connect(container) {
  const request = (method, path, { body, params, headers, timeout = 30000, signal } = {}) => new Promise((resolve, reject) => {
    const url = new URL(path, "http://127.0.0.1:8642");
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const child = spawn("docker", ["exec", "-i", container, "python", "-c", PROXY, method, url.href,
      JSON.stringify({ "Content-Type": "application/json", ...headers })], { stdio: ["pipe", "pipe", "pipe"], signal });
    const timer = timeout ? setTimeout(() => child.kill(), timeout) : null;
    let stderr = "", head = Buffer.alloc(0), settled = false;
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (err) => { if (!settled) { settled = true; reject(err); } });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(new Error(`could not reach the API in the app container${code ? ` (exit ${code})` : ""}; is BawtHub running? Try bh status.${stderr.trim() ? ` ${stderr.trim().split("\n").pop()}` : ""}`));
      }
    });
    child.stdin.end(body === undefined ? "" : JSON.stringify(body));
    const onHead = async (chunk) => {
      head = Buffer.concat([head, chunk]);
      const nl = head.indexOf(10);
      if (nl < 0) return;
      child.stdout.off("data", onHead);
      child.stdout.pause();
      settled = true;
      const status = Number(head.subarray(0, nl).toString());
      const rest = head.subarray(nl + 1);
      async function* stream() {
        if (rest.length) yield rest;
        for await (const c of child.stdout) yield c;
      }
      const res = { status, ok: status >= 200 && status < 300, body: stream() };
      res.text = async () => { let s = ""; for await (const c of res.body) s += c; return s; };
      res.json = async () => JSON.parse(await res.text());
      if (res.ok) return resolve(res);
      const text = (await res.text().catch(() => "")).slice(0, 400);
      let detail = text;
      try { detail = JSON.parse(text).detail ?? text; } catch {}
      reject(new Error(`${method} ${url.pathname}: HTTP ${status}${detail ? ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`));
    };
    child.stdout.on("data", onHead);
  });
  const json = async (method, path, opts) => (await request(method, path, opts)).json();
  // The address people open this install at, or null.
  const address = () => new Promise((resolve) => {
    execFile("docker", ["exec", container, "printenv", "BAWTHUB_BROWSER_CHECK_ORIGIN"], { timeout: 8000 },
      (err, out) => resolve(!err && /^https?:\/\/[^\s/]+\/?$/.test(out.trim()) ? out.trim().replace(/\/$/, "") : null));
  });
  return { request, json, address };
}

// CLI-only install (TASK-3367): the same API over HTTPS on another machine's
// BawtHub, as the token's owner. /v1/x is reached through BawtHub's /api/llm/x
// proxy; the token stays in this process (env, never argv).
function connectRemote(base, token) {
  let origin;
  try { origin = new URL(base); } catch { throw new Error(`the saved BawtHub address is not a URL: ${base}`); }
  if (!/^https?:$/.test(origin.protocol)) throw new Error(`the saved BawtHub address must be http(s): ${base}`);
  if (!token) throw new Error("no connection token saved; run bh connect");
  const request = async (method, path, { body, params, headers, timeout = 30000, signal } = {}) => {
    const route = path.startsWith("/api/") ? path : "/api/llm/" + path.replace(/^\/v1\//, "");
    const url = new URL(origin.href.replace(/\/+$/, "") + route);
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    let res;
    try {
      res = await fetch(url, {
        method, redirect: "manual",
        headers: {
          "Content-Type": "application/json", Authorization: `Bearer ${token}`,
          ...(body?.stream ? { Accept: "text/event-stream" } : {}), ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: [timeout ? AbortSignal.timeout(timeout) : null, signal].filter(Boolean).reduce((a, b) => (a ? AbortSignal.any([a, b]) : b), null) || undefined,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new Error(`could not reach BawtHub at ${origin.origin} (${err.cause?.code || err.message}).`);
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`BawtHub at ${origin.origin} refused the connection token (HTTP ${res.status}). Make a new one under Settings → You → Account → Connection tokens and run bh connect.`);
    }
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`BawtHub at ${origin.origin} redirected to ${res.headers.get("location") || "another address"}; run bh connect with the address you open BawtHub at.`);
    }
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 400);
      let detail = text;
      try { const j = JSON.parse(text); detail = j.detail ?? j.error ?? text; } catch {}
      throw new Error(`${method} ${path}: HTTP ${res.status}${detail ? ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
    }
    const out = { status: res.status, ok: true, body: res.body ?? (async function* () {})() };
    out.text = () => res.text();
    out.json = () => res.json();
    return out;
  };
  const json = async (method, path, opts) => (await request(method, path, opts)).json();
  const address = async () => origin.href.replace(/\/+$/, "");
  return { request, json, address, remote: true, origin: origin.origin };
}

function parseChat(argv) {
  const o = { words: [], stream: true, plain: false, history: null, timeout: 600 };
  const value = (i, flag) => {
    if (i >= argv.length || argv[i].startsWith("-")) throw new UsageError(`${flag} needs a value`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { o.words.push(...argv.slice(i + 1)); break; }
    if (a === "-b" || a === "--bot") o.bot = value(++i, a);
    else if (a === "-m" || a === "--model") o.model = value(++i, a);
    else if (a === "-u" || a === "--user") o.user = value(++i, a);
    else if (a === "-c" || a === "--command") o.command = value(++i, a);
    else if (a === "--plain") o.plain = true;
    else if (a === "--no-stream") o.stream = false;
    else if (a === "--timeout") {
      o.timeout = Number(value(++i, a));
      if (!(o.timeout > 0)) throw new UsageError("--timeout needs a number of seconds");
    } else if (a === "--history") {
      o.history = 10;
      if (/^\d+$/.test(argv[i + 1] || "")) o.history = Number(argv[++i]);
    } else if (a === "-ph" || a === "--print-history") {
      // The old llm flag: N exchanges (a message and its reply), all by default.
      o.history = /^\d+$/.test(argv[i + 1] || "") ? Math.max(1, Number(argv[++i])) * 2 : 500;
    } else if (a === "-dh" || a === "--delete-history") o.action = "delete-history";
    else if (a === "--list-models") o.action = "list-models";
    else if (a === "--status") o.action = "status";
    else if (a === "--job-status") o.action = "job-status";
    else if (a === "--run-job") { o.action = "run-job"; o.job = value(++i, a); }
    else if (a === "-y" || a === "--yes") o.yes = true;
    else if (a.startsWith("-") && a !== "-") throw new UsageError(`unknown chat option: ${a}`);
    else o.words.push(a);
  }
  // Rendered markdown, panels and live redraw only on a terminal; a pipe gets
  // the reply's own text.
  o.rich = !o.plain && Boolean(process.stdout.isTTY);
  return o;
}

const CHAT_USAGE = [
  "Usage: bh chat [-b BOT] [-m MODEL] [-u USER] [--plain] [--no-stream] [-c CMD] [MESSAGE...]",
  "       bh chat [-b BOT] [-u USER] --history [N] | -ph [N] | -dh",
  "       bh chat --list-models | --status | --job-status | --run-job TYPE",
  "",
  "  With a message, asks once and prints the reply. Without one, reads a piped",
  "  message from stdin, or starts an interactive chat in a terminal. Each",
  "  message continues the bot's ongoing conversation, the same thread you see",
  "  in the web app. Replies are rendered as markdown (headings, lists, tables,",
  "  highlighted code) in a panel titled with the bot and model.",
  "",
  "  Interactive: exit, quit or Ctrl-D leaves; Ctrl-C stops a reply. Start a",
  "  line with > for multi-line input, ended by EOF on its own line or Ctrl-D.",
  "  Pasted lines are sent together as one message.",
  "",
  "  -c CMD                run CMD and include its output with the message",
  "  --plain               plain text, no rendering or colors",
  "  --no-stream           wait for the whole reply, then print it",
  "  --history [N]         print the last N messages (default 10)",
  "  -ph, --print-history [N]  print the last N exchanges (default all)",
  "  -dh, --delete-history clear your conversation with the bot (asks first; -y skips)",
  "  --list-models         list the models you can pass with -m",
  "  --status              service status (same as bh status --service)",
  "  --job-status          scheduled jobs and recent runs (same as bh jobs)",
  "  --run-job TYPE        run a scheduled job now (same as bh jobs run TYPE)",
  "  --timeout S           how long to wait for a reply (default 600)",
].join("\n");

async function waitForReply(api, receipt, o, budgetMs = null, onPending = null) {
  const id = receipt.delivery_id;
  if (!id || !receipt.user_message_id) throw new Error("the queued receipt has no delivery id");
  const deadline = budgetMs ? Math.min(o.deadline, Date.now() + budgetMs) : o.deadline;
  const remaining = () => deadline - Date.now();
  for (;;) {
    if (remaining() <= 0 || o.signal?.aborted) return null;
    let reply;
    try {
      reply = await api.json("GET", `/v1/inter-bot-deliveries/${encodeURIComponent(id)}/reply`, {
        params: { bot_id: receipt.bot_id || o.bot, user_id: receipt.user_id || o.user, user_message_id: receipt.user_message_id },
        timeout: Math.max(1, remaining()), signal: o.signal,
      });
    } catch (err) {
      if (remaining() <= 0 || o.signal?.aborted) return null;
      throw err;
    }
    // A lookup that finished after the deadline is not accepted.
    if (remaining() <= 0) return null;
    if (reply.delivery_id !== id) throw new Error("the reply changed delivery identity");
    if (TERMINAL.has(reply.status)) return reply;
    if (onPending) await onPending();
    await sleep(Math.min(1000, Math.max(0, remaining())));
  }
}

// ── Bot identity for the reply panel ────────────────────────────────────────

async function botInfo(api, o) {
  const info = { slug: o.bot ? o.bot.toLowerCase() : null, name: o.bot || "Assistant", color: "green", defaultModel: null };
  if (!o.rich && !o.action) return info;
  const [bots, status] = await Promise.all([
    api.json("GET", "/v1/bots", { timeout: 8000 }).catch(() => null),
    o.bot ? null : api.json("GET", "/v1/status", { timeout: 8000 }).catch(() => null),
  ]);
  if (!info.slug) info.slug = status?.config?.bot_slug || null;
  const bot = (bots?.data || []).find((b) => b.slug === info.slug || (b.aliases || []).includes(info.slug));
  if (bot) {
    info.slug = bot.slug;
    info.name = bot.name || bot.slug;
    info.color = R.botColor(bot);
    info.defaultModel = bot.default_model || null;
  } else if (status?.config?.bot_name) info.name = status.config.bot_name;
  // A connection token can't list bots (the listing carries prompts), so the
  // panel falls back to the slug, title-cased; the model comes from the stream.
  else if (info.slug && info.name === o.bot) info.name = info.slug.replace(/(^|[-_ ])(\w)/g, (_, s, c) => (s ? " " : "") + c.toUpperCase());
  return info;
}

// ── Live reply rendering ────────────────────────────────────────────────────
// The reply streams into a live region that is redrawn as markdown: the first
// paragraph in the bot's panel, then each finished block printed for good and
// only the block still arriving redrawn. Tool calls print between segments.
// Under it all, one line says what the bot is doing, in the web chat's words.

const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
/** Someone else's words as one line of text that can't move the cursor. */
const oneLine = (text) => String(text).replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim();

class LiveReply {
  constructor(o, bot) {
    this.o = o;
    this.bot = bot;
    this.model = null;
    this.rich = o.rich;
    this.panelDone = false;
    this.text = "";          // the current segment (text since the last tool call)
    this.committed = 0;      // blocks of the segment already printed for good
    this.segPrinted = false; // something of this segment is on screen for good
    this.lines = 0;          // lines in the live region
    this.waiting = true;
    this.frame = 0;
    this.turn = trackTurnStatus();
    this.statusShown = false; // the live region ends with the status line
    this.any = false;        // anything printed at all
    this.plainEndsNewline = true;
  }

  width() { return Math.max(30, (process.stdout.columns || 80) - 1); }

  start() {
    if (!this.rich) return;
    process.stdout.write("\x1b[?25l");
    this.spinner = setInterval(() => { this.frame++; this.tick(); }, 100);
    this.draw();
  }

  // Only the status line moves by itself, so only it is redrawn.
  tick() {
    const status = this.statusLine();
    if (!status !== !this.statusShown) this.draw();
    else if (status) process.stdout.write(`\x1b[1F\x1b[2K${status}\n`);
  }

  // What the bot is doing and for how long, always on one line.
  statusLine() {
    const now = this.turn.current(Date.now());
    if (!now && !this.waiting) return "";
    const { label, shortLabel, tone, elapsed } = now || { label: `${this.bot.name} is working…`, elapsed: "" };
    const time = elapsed ? ` · ${elapsed}` : "";
    const room = (process.stdout.columns || 80) - 3 - time.length;
    const fits = (words) => R.visibleWidth(words) < room;
    const words = [label, shortLabel || label].map(oneLine);
    const text = words.find(fits) || R.truncate(words[1], Math.max(2, room));
    return R.paintRuns([{ text: `${SPIN[this.frame % SPIN.length]} ${text}${time}`, style: tone === "attention" ? "yellow" : "dim" }]);
  }

  write(lines) {
    if (lines.length) process.stdout.write(lines.map((l) => l + "\n").join(""));
  }

  erase() {
    if (this.lines) process.stdout.write(`\x1b[${this.lines}F\x1b[J`);
    this.lines = 0;
    this.statusShown = false;
  }

  // Print something outside the reply (a warning, a tool line) above the live region.
  note(fn) {
    if (!this.rich) {
      if (!this.plainEndsNewline) { process.stdout.write("\n"); this.plainEndsNewline = true; }
      fn();
      return;
    }
    this.erase();
    fn();
    this.draw();
  }

  add(text) {
    if (!text) return;
    this.any = true;
    if (!this.rich) {
      process.stdout.write(text);
      this.plainEndsNewline = text.endsWith("\n");
      return;
    }
    this.text += text;
    this.waiting = false;
    if (!this.pending) this.pending = setTimeout(() => { this.pending = null; this.draw(); }, 40);
  }

  panelLines(md, cursor) {
    const w = this.width();
    const body = R.renderMarkdown(md.trim(), w - 6);
    if (cursor) {
      if (!body.length) body.push("");
      body[body.length - 1] += R.paintRuns([{ text: "▌", style: this.bot.color }]);
    }
    return R.panel(body, { title: R.panelTitle(this.bot.name, this.bot.color, this.model), color: this.bot.color, width: w });
  }

  // Print every part of the segment that can no longer change.
  commit(final) {
    const w = this.width();
    const out = [];
    if (!this.panelDone && this.text.trim()) {
      const s = R.splitFirst(this.text, { final });
      if (!s.split && !final) return out;
      out.push(...this.panelLines(s.first, false));
      this.panelDone = true;
      this.segPrinted = true;
      this.text = s.rest.replace(/^\s*\n/, "");
      this.committed = 0;
    }
    if (this.panelDone && this.text.trim()) {
      const blocks = R.splitBlocks(this.text);
      const upto = final ? blocks.length : blocks.length - 1;
      for (; this.committed < upto; this.committed++) {
        if (this.segPrinted) out.push("");
        out.push(...R.renderBlock(blocks[this.committed].src, w));
        this.segPrinted = true;
      }
    }
    return out;
  }

  draw() {
    if (!this.rich || this.closed) return;
    const settled = this.commit(false);
    let live = [];
    if (!this.text.trim()) {
      // Nothing of a reply to show yet.
    } else if (!this.panelDone) {
      live = this.panelLines(this.text, true);
    } else {
      const blocks = R.splitBlocks(this.text);
      const last = blocks[blocks.length - 1];
      if (last && this.committed < blocks.length) {
        live = R.renderBlock(last.src, this.width(), true);
        if (this.segPrinted) live.unshift("");
        live[live.length - 1] += R.paintRuns([{ text: "▌", style: this.bot.color }]);
      }
    }
    // Only what fits on screen can be redrawn; show the newest part.
    const max = Math.max(3, (process.stdout.rows || 24) - 2);
    const status = this.statusLine();
    if (status) live.push(status);
    if (live.length > max) live = live.slice(-max);
    this.erase();
    this.write(settled);
    this.write(live);
    this.lines = live.length;
    this.statusShown = Boolean(status);
  }

  // End the current text segment (before a tool line, or at the end).
  endSegment() {
    if (!this.rich) return;
    clearTimeout(this.pending); this.pending = null;
    this.erase();
    this.write(this.commit(true));
    this.text = ""; this.committed = 0; this.segPrinted = false;
  }

  tool(line) {
    this.any = true;
    if (!this.rich) { this.note(() => console.log(line)); return; }
    this.endSegment();
    this.write([line]);
    this.waiting = true;
    this.draw();
  }

  finish() {
    if (this.closed) return;
    if (this.rich) {
      clearInterval(this.spinner);
      this.waiting = false;
      this.endSegment();
      process.stdout.write("\x1b[?25h");
    } else if (!this.plainEndsNewline) process.stdout.write("\n");
    this.closed = true;
  }
}

function toolLine(o, name, args) {
  return R.toolCallLine(name || "tool", args, { plain: !o.rich });
}

const asksForAccess = (name) => String(name || "").split("__").pop() === "computer_access_request";

/**
 * A bot asked to use the computer. Only a signed-in person can allow it, on the
 * card in the web chat, so the reply ends with what it is for and where that is.
 */
function noteAccessRequest(o, { purpose, result, messageId }) {
  // The result is JSON, sometimes as text inside more JSON.
  const text = typeof result === "string" ? result : JSON.stringify(result ?? "");
  if (/\\*"status\\*"\s*:\s*\\*"requested\\*"/.test(text)) o.access.set(oneLine(purpose || ""), messageId);
}

async function printAccessRequests(api, o, bot) {
  if (!o.access.size) return;
  const address = await api.address();
  const slug = bot.slug || o.bot;
  // Piped replies stay the reply's own text; this goes beside them.
  const print = o.rich ? console.log : console.error;
  print("");
  for (const [what, messageId] of o.access) {
    const link = address && (slug ? `${address}/chat/${encodeURIComponent(slug)}${messageId ? `?message=${encodeURIComponent(messageId)}` : ""}` : address);
    print(`${bot.name} needs computer access${what ? `: ${what}` : ""}`);
    print(link ? `Allow it here: ${link}` : `Allow it in your chat with ${bot.name} in BawtHub.`);
  }
}

/** Print the recorded tool calls (and results) of a finished turn that did not stream them. */
async function showRecorded(api, live, reply, receipt, o) {
  if (!reply?.turn_id) return;
  const messageId = reply.user_message_id || receipt.user_message_id;
  let events = [];
  try {
    ({ events = [] } = await api.json("GET", "/v1/tool-calls", {
      params: { message_id: messageId, bot_id: receipt.bot_id || o.bot, user_id: receipt.user_id || o.user },
      signal: o.signal,
    }));
  } catch { return; }
  for (const event of events) {
    if (event.turn_id !== reply.turn_id) continue;
    for (const call of event.tool_calls || []) {
      const name = call.name || call.tool || "tool";
      live.tool(toolLine(o, name, call.arguments));
      if (call.result) live.tool(R.toolResultLine(name, call.result, { plain: !o.rich }));
      if (!asksForAccess(name)) continue;
      let args = call.arguments;
      try { if (typeof args === "string") args = JSON.parse(args); } catch {}
      noteAccessRequest(o, { purpose: args?.purpose, result: call.result, messageId });
    }
  }
}

/**
 * Where this message's answer starts in the running turn's text: 0 when the
 * turn is its own, further in when it joined a turn already running, and null
 * when the turn isn't answering it (yet).
 */
async function answerStart(api, receipt, o, turnId) {
  if (receipt.turn_id === turnId) return 0;
  if (!receipt.delivery_id || !receipt.user_message_id) return null;
  const params = { bot_id: receipt.bot_id || o.bot, user_id: receipt.user_id || o.user };
  const reply = await api.json("GET", `/v1/inter-bot-deliveries/${encodeURIComponent(receipt.delivery_id)}/reply`, {
    params: { ...params, user_message_id: receipt.user_message_id }, timeout: 8000, signal: o.signal,
  });
  if (reply.turn_id !== turnId) return null;
  if (!reply.merged_into_message_id) return 0;
  const { messages = [] } = await api.json("GET", "/v1/history", { params: { ...params, limit: 30 }, timeout: 8000, signal: o.signal });
  return messages.find((m) => m.id === receipt.user_message_id)?.interrupt_content_offset ?? null;
}

/**
 * A bot that leaves a command running has finished its answer, but its turn
 * stays open for the command. Show the answer now instead of when that ends.
 * Called again, it adds only what is new. Returns whether it printed anything.
 */
async function showHeldAnswer(api, live, receipt, o, waiting = null) {
  const botId = receipt.bot_id || o.bot;
  let now, from;
  try {
    now = await api.json("GET", `/v1/bots/${encodeURIComponent(botId)}/latest`, {
      params: { user_id: receipt.user_id || o.user }, timeout: 8000, signal: o.signal,
    });
    const phase = now.live_phase;
    if (phase?.phase === "waiting_background") waiting = phase.text || waiting;
    else if (phase?.phase) return false;
    if (!waiting || !now.streaming || !now.turn_id || !now.full_text) return false;
    from = o.held ? 0 : await answerStart(api, receipt, o, now.turn_id);
  } catch { return false; }
  if (from === null) return false;
  const shown = o.held?.text || "";
  if (!now.full_text.startsWith(shown)) return false;
  // The offset counts characters, not UTF-16 units.
  const fresh = from ? [...now.full_text].slice(from).join("").trimStart() : now.full_text.slice(shown.length);
  if (!fresh) return false;
  const first = !o.held;
  o.held = { text: now.full_text, left: now.full_text, waiting: oneLine(waiting) };
  if (first && !from) await showRecorded(api, live, now, receipt, o);
  live.add(fresh);
  return true;
}

/** The end of an answer is recorded a moment after the wait begins, so look until it stops growing. */
async function followHeldAnswer(api, live, receipt, o, waiting) {
  for (let look = 0, quiet = 0; look < 6 && quiet < 2; look++) {
    if (look) await sleep(1000);
    if (o.signal?.aborted || Date.now() >= o.deadline) return;
    quiet = (await showHeldAnswer(api, live, receipt, o, waiting)) ? 0 : quiet + 1;
  }
}

/** The part of a reply that showHeldAnswer has not printed already. */
function unseen(o, text) {
  const left = o.held?.left;
  if (!left) return text;
  const same = Math.min(left.length, text.length);
  const seen = left.slice(0, same) === text.slice(0, same);
  o.held.left = seen ? left.slice(same) : "";
  return seen ? text.slice(same) : `\n\n${text}`;
}

function noteStillWaiting(o, bot) {
  warn(`${bot.name}'s answer is above. The turn is still open (${o.held.waiting}); anything it adds will be in the web app.`);
}

async function resolveQueued(api, receipt, o, bot) {
  const ref = receipt.delivery_id || receipt.turn_id || "unknown";
  if (receipt.object === "chat.completion.in_flight") {
    warn(`Turn ${ref} was already accepted; check its reply in the web app.`);
    return false;
  }
  const live = new LiveReply(o, bot);
  live.start();
  const before = o.held;
  if (before) before.left = before.text;
  let polls = 0;
  try {
    const reply = await waitForReply(api, receipt, o, null,
      () => (polls++ % 5 ? null : showHeldAnswer(api, live, receipt, o)));
    if (o.signal?.aborted) { live.finish(); interrupted(); return false; }
    if (!reply && o.held) { live.finish(); noteStillWaiting(o, bot); return true; }
    if (!reply) { live.finish(); warn(`Timed out. Request ${ref} was accepted and may still finish; its reply will appear in the web app. It was not resent.`); return false; }
    if (reply.status !== "DELIVERED" || typeof reply.response_text !== "string") {
      live.finish();
      warn(`Request ${ref} ended with status ${reply.status}.`);
      return false;
    }
    if (!o.held) await showRecorded(api, live, reply, receipt, o);
    if (reply.model) live.model = reply.model;
    const rest = unseen(o, reply.response_text).replace(/\n*$/, "\n");
    // What was shown before the stream ended already closed its own line.
    live.add(before ? rest.replace(/^\n+/, "\n") : rest);
    live.finish();
    return true;
  } finally { live.finish(); }
}

function interrupted() {
  warn("Interrupted. The bot may still finish this turn; its reply will be in the web app (bh chat --history).");
}

/**
 * The reply stream dropped before the reply finished and the service gave no
 * delivery to wait on: find this message in the conversation and wait for
 * the bot's answer to appear after it. Nothing is resent.
 */
async function recoverFromHistory(api, message, o, bot, sentAt) {
  const want = message.trim();
  let last = null;
  while (Date.now() < o.deadline && !o.signal?.aborted) {
    await sleep(2000);
    let data;
    try {
      data = await api.json("GET", "/v1/history", { params: { bot_id: bot.slug || o.bot, user_id: o.user, limit: 30 }, signal: o.signal });
    } catch { continue; }
    const msgs = data.messages || [];
    let at = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === "user" && String(msgs[i].content || "").trim() === want && (Number(msgs[i].timestamp) || 0) >= sentAt - 900) { at = i; break; }
    }
    if (at < 0) continue;
    const replies = msgs.slice(at + 1).filter((m) => m.role === "assistant" && m.content);
    if (!replies.length) continue;
    // Wait until the answer stops changing between two looks.
    const sig = replies.map((m) => `${m.id}:${String(m.content).length}`).join(",");
    if (sig !== last) { last = sig; continue; }
    const live = new LiveReply(o, bot);
    live.start();
    live.model = replies[replies.length - 1].model || null;
    live.add(replies.map((m) => String(m.content).trim()).join("\n\n") + "\n");
    live.finish();
    return true;
  }
  if (o.signal?.aborted) { interrupted(); return false; }
  warn("Timed out waiting for the reply; the turn may still finish and appear in the web app. It was not resent.");
  return false;
}

async function ask(api, message, opts, bot) {
  // One deadline covers the request and any wait for a queued reply.
  const abort = new AbortController();
  currentAbort = abort;
  const o = { ...opts, deadline: Date.now() + opts.timeout * 1000, signal: abort.signal, access: new Map() };
  try {
    const answered = await askOnce(api, message, o, bot);
    await printAccessRequests(api, o, bot);
    return answered;
  } finally {
    if (currentAbort === abort) currentAbort = null;
  }
}

async function askOnce(api, message, o, bot) {
  const body = { messages: [{ role: "user", content: message }], stream: o.stream };
  if (o.bot) body.bot_id = o.bot;
  if (o.model) body.model = o.model;
  if (o.user) body.user = o.user;
  const sentAt = Date.now() / 1000;
  if (!o.stream) {
    let data;
    try {
      data = await api.json("POST", "/v1/chat/completions", { body, timeout: o.timeout * 1000, signal: o.signal });
    } catch (err) {
      if (o.signal.aborted) { interrupted(); return false; }
      throw err;
    }
    if (QUEUED.has(data?.object)) return resolveQueued(api, data, o, bot);
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== "string") { warn("The service returned no reply text."); return false; }
    const live = new LiveReply(o, bot);
    live.model = data.model || null;
    live.start();
    live.add(text.replace(/\n*$/, "\n"));
    live.finish();
    return true;
  }
  const live = new LiveReply(o, bot);
  live.start();
  let res;
  try {
    res = await api.request("POST", "/v1/chat/completions", {
      body,
      timeout: Math.max(1, o.deadline - Date.now()),
      headers: { "X-LLM-Bawt-Extension-Events": "comment", "X-LLM-Bawt-Admission-Events": "comment", "X-LLM-Bawt-Turn-Events": "comment" },
      signal: o.signal,
    });
  } catch (err) {
    live.finish();
    if (o.signal.aborted) { interrupted(); return false; }
    throw err;
  }
  const decoder = new TextDecoder();
  let buffer = "", answered = false, admitted = null, done = false, failure = null, dropped = null;
  let liveTools = 0, recordedShown = false;
  const seenCalls = new Set(), purposes = new Map();
  const admit = (receipt) => { admitted = receipt; live.turn.follow(receipt.user_message_id); };
  const onTurnEvent = async (event) => {
    live.turn.feed(event);
    // Not only this message's own turn: it may have joined one already waiting.
    if (event.phase === "waiting_background" && admitted && !answered) {
      await followHeldAnswer(api, live, admitted, o, event.text || "waiting on a background command");
      return;
    }
    if (event._type !== "tool_event" || !asksForAccess(event.tool_name)) return;
    const id = event.tool_use_id || event.call_id;
    if (event.arguments?.purpose) purposes.set(id, event.arguments.purpose);
    // Another message's turn can be running; its request belongs to that one.
    if (event.event !== "tool_end" || (admitted && event.trigger_message_id && event.trigger_message_id !== admitted.user_message_id)) return;
    noteAccessRequest(o, {
      purpose: purposes.get(id), result: event.result, messageId: event.trigger_message_id || admitted?.user_message_id,
    });
  };
  const handle = async (line) => {
    if (line.startsWith(ADMISSION.trim())) {
      try {
        const receipt = JSON.parse(line.slice(ADMISSION.trim().length));
        if (QUEUED.has(receipt?.object)) admit(receipt);
      } catch {}
      return;
    }
    if (line.startsWith(EXTENSION)) line = "data: " + line.slice(EXTENSION.length);
    if (!line.startsWith("data: ")) return;
    const data = line.slice(6);
    if (data === "[DONE]") { done = true; return; }
    let chunk;
    try { chunk = JSON.parse(data); } catch { return; }
    if (!chunk || typeof chunk !== "object") return;
    if (QUEUED.has(chunk.object)) { admit(chunk); return; }
    if (chunk.object === "service.turn_event") { if (chunk.event) await onTurnEvent(chunk.event); return; }
    if (chunk.error && typeof chunk.error === "object") { failure = chunk.error.message || "the reply stream failed"; done = true; return; }
    if (chunk.object === "service.warning") {
      if (chunk.model) live.model = chunk.model;
      live.note(() => { for (const w of chunk.warnings || []) warn(String(w)); });
      return;
    }
    if (chunk.model && !live.model) live.model = chunk.model;
    const delta = chunk.choices?.[0]?.delta || {};
    for (const call of delta.tool_calls || []) {
      const key = call.id || `${chunk.id}:${call.index}`;
      if (seenCalls.has(key)) continue;
      seenCalls.add(key);
      liveTools++;
      live.tool(toolLine(o, call.function?.name, call.function?.arguments));
    }
    if (delta.content) {
      // A queued turn streams its text only once it ends; show the tools it
      // ran (recorded, with results) first, as the old CLI did.
      if (admitted && !answered && !liveTools && !recordedShown && !o.held) {
        recordedShown = true;
        const reply = await waitForReply(api, admitted, o, 5000).catch(() => null);
        if (reply?.status === "DELIVERED") await showRecorded(api, live, reply, admitted, o);
      }
      live.add(unseen(o, delta.content));
      answered = true;
    }
  };
  try {
    for await (const part of res.body) {
      buffer += decoder.decode(part, { stream: true });
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) await handle(line);
        if (done) break;
      }
      if (done) break;
    }
  } catch (err) {
    // undici reports a dropped connection as "terminated"; that is not the
    // end of the turn, so recover below instead of giving up.
    dropped = err;
  }
  live.finish();
  if (o.signal.aborted) { interrupted(); return false; }
  if (!done && !dropped && Date.now() >= o.deadline) {
    if (o.held) { noteStillWaiting(o, bot); return true; }
    warn(admitted
      ? `Timed out. Request ${admitted.delivery_id || admitted.turn_id || "unknown"} was accepted and may still finish; its reply will appear in the web app. It was not resent.`
      : "Timed out waiting for the reply; the turn may still finish and appear in the web app.");
    return false;
  }
  const complete = done && !failure;
  if (complete && answered) return true;
  const cut = dropped || (!done && !failure);
  // An admitted turn whose stream ended without a full answer (still
  // pending, an error frame, or a dropped connection): wait for that exact
  // delivery's recorded reply instead of resubmitting the message.
  if (admitted && (!answered || cut)) {
    if (failure && !o.held) warn(failure);
    if (cut) console.error(dim(answered ? "The connection dropped mid-reply; fetching the whole reply…" : "The connection dropped; waiting for the reply…"));
    return resolveQueued(api, admitted, o, bot);
  }
  if (cut && !failure) {
    console.error(dim(answered ? "The connection dropped mid-reply; waiting for the whole reply…" : "The connection dropped; waiting for the reply…"));
    return recoverFromHistory(api, message, o, bot, sentAt);
  }
  if (failure) warn(`bh: ${failure}`);
  else warn("The service returned no reply text; check bh logs app.");
  return false;
}

// ── History ─────────────────────────────────────────────────────────────────

async function history(api, o, bot) {
  const data = await api.json("GET", "/v1/history", { params: { bot_id: o.bot, user_id: o.user, limit: o.history } });
  const msgs = (data.messages || []).filter((m) => (m.role === "user" || m.role === "assistant") && m.content);
  if (!o.rich) {
    for (const m of msgs) {
      const when = m.timestamp ? new Date(m.timestamp * 1000).toLocaleString() : "";
      const who = m.role === "user" ? (m.author?.display_name || m.author?.entity_id || "you") : (m.author?.display_name || m.author?.entity_id || o.bot || "bot");
      console.log(o.plain ? `${who}: ${m.content}` : `${who} ${when}\n${m.content}\n`);
    }
    return;
  }
  if (!msgs.length) { console.log(R.paintRuns([{ text: "No conversation history found.", style: "italic" }])); return; }
  // Tool calls each message started, shown under it as in the live chat.
  const ids = msgs.filter((m) => m.role === "user" && m.id).map((m) => m.id);
  const tools = new Map();
  if (ids.length) {
    try {
      const { events = [] } = await api.json("GET", "/v1/tool-calls", { params: { bot_id: bot.slug || o.bot, user_id: o.user, message_ids: ids.join(","), limit: 1000 } });
      for (const e of events) {
        const list = tools.get(e.message_id) || [];
        list.push(...(e.tool_calls || []));
        tools.set(e.message_id, list);
      }
    } catch {}
  }
  const w = Math.max(30, (process.stdout.columns || 80) - 1);
  const rule = (color) => R.paintRuns([{ text: "─".repeat(w), style: color }]);
  console.log();
  console.log(R.paintRuns([{ text: "Conversation History", style: "bold" }]));
  console.log(rule("#555555"));
  for (const m of msgs) {
    const when = m.timestamp ? new Date(m.timestamp * 1000).toLocaleString() : "";
    if (m.role === "user") {
      const who = m.author?.display_name || m.author?.entity_id || "You";
      console.log();
      const head = [{ text: `${who}:`, style: "bold blue" }, { text: " " }];
      const lines = String(m.content).split("\n");
      console.log(R.paintRuns([...head, { text: lines[0] }, { text: when ? `  ${when}` : "", style: "dim" }]));
      for (const l of lines.slice(1)) console.log(l);
      for (const call of tools.get(m.id) || []) {
        const name = call.name || call.tool || "tool";
        console.log(toolLine(o, name, call.arguments));
        if (call.result) console.log(R.toolResultLine(name, call.result));
      }
    } else {
      const name = m.author?.display_name || bot.name;
      console.log(R.renderReply(String(m.content), { name, color: bot.color, model: m.model || null, width: w }).join("\n"));
    }
    console.log(rule("#333333"));
  }
}

// ── Other chat actions (the old llm flags) ──────────────────────────────────

async function listModels(api, o, bot) {
  const { data = [] } = await api.json("GET", "/v1/models");
  const rows = data.map((m) => ({ id: m.id, type: m.type || "", description: (m.description || m.model_id || "").replace(/\|/g, "\\|") }));
  if (!o.rich) {
    for (const r of rows) console.log(`${r.id}${r.id === bot.defaultModel ? " *" : ""}\t${r.type}\t${r.description}`);
    return 0;
  }
  const md = ["| Model | Type | Description |", "|:--|:--|:--|",
    ...rows.map((r) => `| ${r.id === bot.defaultModel ? `**${r.id}** ★` : r.id} | ${r.type} | ${r.description} |`)].join("\n");
  console.log(R.renderMarkdown(md, Math.max(30, (process.stdout.columns || 80) - 1)).join("\n"));
  if (bot.defaultModel) console.log(dim(`★ ${bot.name}'s default. Pick another with: bh chat -m MODEL`));
  return 0;
}

function askYesNo(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => { rl.close(); resolve(/^y(es)?$/i.test(answer.trim())); });
    rl.on("SIGINT", () => { rl.close(); process.stdout.write("\n"); resolve(false); });
  });
}

async function deleteHistory(api, o, bot) {
  if (!o.yes) {
    if (!process.stdin.isTTY) throw new UsageError("-dh asks before clearing; pass -y to clear without asking");
    if (!(await askYesNo(`Clear your whole conversation with ${bot.name}? This cannot be undone. [y/N] `))) {
      console.log("Nothing cleared.");
      return 0;
    }
  }
  const r = await api.json("DELETE", "/v1/history", { params: { bot_id: bot.slug || o.bot, user_id: o.user } });
  if (r?.success === false) { warn(r.message || "Could not clear the history."); return 1; }
  console.log(paint("32", `Chat history with ${bot.name} cleared.`));
  return 0;
}

function withCommand(message, o) {
  if (!o.command) return message;
  const r = spawnSync("sh", ["-c", o.command], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
  const output = `${r.stdout || ""}${r.stderr || ""}`.trim();
  return `${message ? message + "\n\n" : ""}Output of \`${o.command}\`:\n\`\`\`\n${output}\n\`\`\``;
}

async function readStdin() {
  let s = "";
  for await (const c of process.stdin) s += c;
  return s.trim();
}

// Without -u, use the installation's only person; several need a choice.
async function resolveUser(api, o) {
  if (o.user) return;
  // CLI-only: the connection token decides who you are (BawtHub binds it upstream).
  if (api.remote) {
    const me = await api.json("GET", "/api/chat/auth");
    if (me?.entity_id) o.user = me.entity_id;
    return;
  }
  const { profiles = [] } = await api.json("GET", "/v1/profiles", { params: { entity_type: "user" } });
  const people = profiles.filter((p) => p.entity_type === "user" && !p.is_service).map((p) => p.entity_id);
  if (people.length === 1) o.user = people[0];
  else if (people.length > 1) throw new UsageError(`choose who you are with -u (${people.join(", ")})`);
}

// ── Interactive chat ────────────────────────────────────────────────────────

/** Read one message. Pasted lines arrive together and are sent as one; ">" starts multi-line input. */
function readMessage(saved) {
  return new Promise((resolve) => {
    const prompt = R.paintRuns([{ text: "› ", style: "bold blue" }]);
    const more = R.paintRuns([{ text: "… ", style: "dim" }]);
    const rl = readline.createInterface({
      input: process.stdin, output: process.stdout, prompt, terminal: true,
      history: [...saved], historySize: 500, removeHistoryDuplicates: true,
    });
    const lines = [];
    let multi = false, timer = null, settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      saved.splice(0, saved.length, ...(rl.history || []));
      rl.close();
      resolve(value);
    };
    rl.on("line", (line) => {
      if (multi) {
        if (line.trim() === "EOF") return finish(lines.join("\n"));
        lines.push(line);
        rl.setPrompt(more); rl.prompt();
        return;
      }
      if (!lines.length && /^\s*>/.test(line)) {
        multi = true;
        const first = line.replace(/^\s*>\s?/, "");
        if (first.trim()) lines.push(first);
        console.log(dim("Multi-line message: finish with EOF on its own line, or Ctrl-D."));
        rl.setPrompt(more); rl.prompt();
        return;
      }
      lines.push(line);
      clearTimeout(timer);
      timer = setTimeout(() => finish(lines.join("\n")), 30);
    });
    rl.on("SIGINT", () => {
      if (multi || rl.line) {
        // Ctrl-C drops what was typed, like a shell.
        lines.length = 0; multi = false;
        process.stdout.write("\n");
        rl.write(null, { ctrl: true, name: "u" });
        rl.setPrompt(prompt); rl.prompt();
        return;
      }
      process.stdout.write("\n");
      finish(null);
    });
    rl.on("close", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      saved.splice(0, saved.length, ...(rl.history || []));
      if (multi) process.stdout.write("\n");
      resolve(lines.length ? lines.join("\n") : null);
    });
    rl.prompt();
  });
}

/** Run a reply with the keyboard in raw mode, so Ctrl-C stops the reply (not bh) and typing doesn't scribble on it. */
async function withReplyKeys(fn) {
  const stdin = process.stdin;
  if (!stdin.isTTY) return fn();
  const onData = (d) => { if (d.includes(3)) currentAbort?.abort(); };
  stdin.setRawMode(true);
  stdin.on("data", onData);
  stdin.resume();
  try { return await fn(); } finally {
    stdin.off("data", onData);
    stdin.setRawMode(false);
    stdin.pause();
  }
}

async function interactive(api, o, bot) {
  const name = R.paintRuns([{ text: bot.name, style: `bold ${bot.color}` }]);
  console.log(`${dim("Chatting with")} ${name}${dim(". Type exit or quit, or press Ctrl-D, to leave; Ctrl-C stops a reply.")}`);
  console.log(dim("Start a line with > for a multi-line message (end it with EOF or Ctrl-D)."));
  const saved = [];
  for (;;) {
    const input = await readMessage(saved);
    if (input === null) break;
    const text = input.trim();
    if (!text) continue;
    if (/^\/?(exit|quit)$/i.test(text)) break;
    console.log();
    try {
      await withReplyKeys(() => ask(api, input.replace(/\s+$/, ""), o, bot));
    } catch (err) {
      // Never let one failed message end the chat.
      warn(`bh: ${err.message}`);
    }
    console.log();
  }
  console.log(dim("Bye."));
  return 0;
}

async function chat(api, argv) {
  const o = parseChat(argv);
  if (o.action === "status") return serviceStatus(api);
  if (o.action === "job-status") return jobs(api, []);
  if (o.action === "run-job") return jobs(api, ["run", o.job]);
  await resolveUser(api, o);
  const bot = await botInfo(api, o);
  if (o.action === "list-models") return listModels(api, o, bot);
  if (o.action === "delete-history") return deleteHistory(api, o, bot);
  if (o.history !== null) { await history(api, o, bot); return 0; }
  let message = o.words.join(" ").trim();
  if (!message && !process.stdin.isTTY) message = await readStdin();
  if (message || o.command) {
    process.on("SIGINT", () => { if (currentAbort) currentAbort.abort(); else process.exit(130); });
    return (await ask(api, withCommand(message, o), o, bot)) ? 0 : 1;
  }
  return interactive(api, o, bot);
}

const when = (v) => (v ? new Date(v).toLocaleString() : "—");

async function jobs(api, argv) {
  const [sub, arg] = argv;
  if (sub === "run") {
    if (!arg || argv.length !== 2) throw new UsageError("usage: bh jobs run JOB_TYPE");
    if (api.remote) throw new UsageError("bh jobs run is not available over a connection token; run it on the machine that hosts BawtHub.");
    const r = await api.json("POST", `/v1/jobs/${encodeURIComponent(arg)}/trigger`);
    console.log(r.message || (r.success ? `Triggered ${arg}; the scheduler runs it on its next check.` : JSON.stringify(r)));
    return r.success === false ? 1 : 0;
  }
  if (sub !== undefined && sub !== "runs") throw new UsageError("usage: bh jobs [runs [N] | run JOB_TYPE]");
  if (sub === undefined) {
    const { jobs: list = [] } = await api.json("GET", "/v1/jobs");
    console.log(paint("1", "Scheduled jobs"));
    for (const j of list) {
      console.log(`  ${(j.enabled ? "✓" : "✗")} ${String(j.job_type).padEnd(24)} ${String(j.bot_id ?? "").padEnd(12)} last ${when(j.last_run_at)} · next ${when(j.next_run_at)}${j.last_status ? ` · ${j.last_status}` : ""}`);
    }
    if (!list.length) console.log("  none");
  }
  const limit = sub === "runs" && /^\d+$/.test(arg || "") ? Number(arg) : 10;
  const { runs = [] } = await api.json("GET", "/v1/jobs/runs", { params: { limit } });
  console.log(paint("1", "Recent runs"));
  for (const r of runs) {
    const ms = r.duration_ms != null ? `${(r.duration_ms / 1000).toFixed(1)} s` : "";
    console.log(`  ${when(r.started_at)}  ${String(r.job_type ?? "").padEnd(24)} ${String(r.bot_id ?? "").padEnd(12)} ${r.status ?? ""} ${ms}${r.error_message ? ` · ${String(r.error_message).slice(0, 80)}` : ""}`);
  }
  if (!runs.length) console.log("  none");
  return 0;
}

async function serviceStatus(api) {
  const s = await api.json("GET", "/v1/status");
  const scalar = (v) => v === null || ["string", "number", "boolean"].includes(typeof v);
  for (const [section, value] of Object.entries(s)) {
    if (!value || typeof value !== "object") continue;
    console.log(paint("1", section[0].toUpperCase() + section.slice(1)));
    for (const [k, v] of Object.entries(value)) if (scalar(v)) console.log(`  ${k.replace(/_/g, " ").padEnd(26)} ${v ?? "—"}`);
  }
  return 0;
}

// CLI-only: who the saved token signs in as, on which BawtHub.
async function whoami(api) {
  const me = await api.json("GET", "/api/chat/auth");
  const who = me?.entity_id || me?.user;
  // Only a token-backed sign-in counts; a proxy or picker identity proves nothing about the token.
  if (me?.sign_in !== "user") {
    throw new Error(`BawtHub at ${api.origin} has no sign-in that checks connection tokens (sign-in: ${me?.sign_in ?? "unknown"}). bh needs BawtHub's own sign-in turned on (installer: configure --access signin).`);
  }
  if (!who) throw new Error(`BawtHub at ${api.origin} did not accept the connection token. Make a new one under Settings → You → Account → Connection tokens and run bh connect.`);
  console.log(`Connected to ${api.origin} as ${who} (CLI-only install).`);
  return 0;
}

async function main() {
  const [command, container, ...argv] = process.argv.slice(2);
  const options = argv.indexOf("--") < 0 ? argv : argv.slice(0, argv.indexOf("--"));
  if (command === "chat" && (options.includes("-h") || options.includes("--help"))) { console.log(CHAT_USAGE); return 0; }
  const remote = container === "--remote";
  if (!container) throw new Error("BawtHub's app service is not running; start it with bh start.");
  const token = process.env.BAWTHUB_TOKEN || "";
  // Never hand the token to a -c command or any other child process.
  delete process.env.BAWTHUB_TOKEN;
  const api = remote ? connectRemote(process.env.BAWTHUB_URL || "", token) : await connect(container);
  if (command === "chat") return chat(api, argv);
  if (command === "jobs") return jobs(api, argv);
  if (command === "service-status") return serviceStatus(api);
  if (command === "whoami" && remote) return whoami(api);
  throw new UsageError(`unknown command: ${command}`);
}

main().then((code) => { process.exitCode = code; }).catch((err) => {
  console.error(`bh: ${err.message}`);
  if (err instanceof UsageError && process.argv[2] === "chat") console.error(CHAT_USAGE);
  process.exitCode = err instanceof UsageError ? 2 : 1;
});
