#!/usr/bin/env node
// Tool card one-line test (TASK-3737): a minimized tool card is one line on a
// phone.
//
// Boots the real app with Vite on the keystroke budget test's fixture backend,
// opens a chat whose reply made every kind of call in CALLS, and measures the
// laid-out boxes in headless Chrome at iPhone widths with the bot strip
// showing. For each card:
//   one line    - every visible part of the header (status, tool name, summary
//                 pieces, counts, size, buttons) overlaps every other vertically
//   no extra    - nothing is laid out under the header row (a path line)
//   summary     - the path, command or outcome keeps a readable width
//   no overflow - nothing spills past the card's own edge, and the text
//                 and buttons stay clear of the bot strip
// A failure names the tool and the width.
//
// Adding a card: append to CALLS. Then
//   make ci-tool-card-line
//
// Run: node scripts/tool-card-line/run.mjs [--shots <dir>]
// Chrome: $CHROME_PATH, else /usr/bin/google-chrome.

import { createServer } from "vite";
import { chromium } from "playwright-core";
import { createFixtureBackend, USER } from "../keystroke-budget/fixtures.mjs";

const WIDTHS = [390, 375];
const HEIGHT = 844;
const MIN_SUMMARY = 32; // px left for the path, command or outcome: a few letters
const BOT = "alpha";
const ROOT = "/srv/work/.agent-work/scratch/example-project/";
const EDITED = `${ROOT}frontend/src/components/ToolCardHeaderInfo.tsx`;
const LONG = "result text ".repeat(400);

/** `label` names the card in failures; the rest is a persisted tool call. */
const CALLS = [
  { label: "Read, long path", name: "Read", arguments: { file_path: `${ROOT}renders-at-many-widths-800.webp` }, result: LONG },
  { label: "Bash, no description", name: "Bash", arguments: { command: "rg -n 'mobile|phone|portrait' /srv/work/captures/aee216f37/* --glob '*.webp'" }, result: LONG },
  { label: "Bash, described", name: "Bash", arguments: { command: "mkdir -p r4/final && cp captures/*.webp r4/final && commit-slice --all", description: "Check the first captures and match each to its page" }, result: LONG },
  { label: "Edit, with counts", name: "Edit", arguments: { file_path: EDITED, old_string: "a\nb", new_string: `a\n${"c\n".repeat(140)}` }, result: "updated successfully" },
  { label: "Write, with counts", name: "Write", arguments: { file_path: EDITED, content: "x\n".repeat(1200) }, result: "created successfully" },
  { label: "Grep, pattern and path", name: "Grep", arguments: { pattern: "ToolCardPathLine|ToolCardHeaderSummary", path: ROOT }, result: LONG },
  { label: "MCP tool, long summary", name: "mcp__fixture__inspect_every_running_service", arguments: { query: "which services restarted since the last release and why", scope: "everything on this host" }, result: LONG },
  { label: "Bash, failed", name: "Bash", arguments: { command: "pnpm test src/components/one.test.ts", description: "Run the focused test for the header component" }, result: "Error: exit code 1", is_error: true },
  { label: "MCP tool, failed", name: "mcp__fixture__update_record", arguments: { record: "example" }, result: '{"error":"Insufficient permission to change this record while it is locked by another editor"}', is_error: true },
  { label: "Bash, pre-approved", name: "Bash", arguments: { command: "systemctl restart example.service && systemctl status example.service", description: "Restart the example service" }, result: LONG, preapproved: true },
  { label: "Bash, running", name: "Bash", arguments: { command: "sleep 600 && echo finished waiting for the build", description: "Wait for the build to finish" }, result: null, status: "pending" },
].map((call, index) => ({ ...call, id: `call-${index}` }));
const FINISHED = CALLS.filter((call) => call.status !== "pending");

const MESSAGE = "11111111-1111-4111-8111-111111111111";
const LIVE_MESSAGE = "33333333-3333-4333-8333-333333333333";
const TURN = "fixture-turn";
const now = Math.floor(Date.now() / 1000);
const author = (type, id, name) => ({ entity_type: type, entity_id: id, display_name: name, status: "canonical" });

const fx = createFixtureBackend({
  "GET /api/preferences": () => ({ "chat-tool-card-density": "minimal" }),
  "GET /api/chat/history": () => ({
    messages: [
      { id: MESSAGE, role: "user", content: "Check the captures.", timestamp: now - 60, author: author("user", USER, "Test User") },
      { id: "22222222-2222-4222-8222-222222222222", role: "assistant", content: "Checked them all.", timestamp: now - 5, author: author("bot", BOT, "Alpha") },
      { id: LIVE_MESSAGE, role: "user", content: "Now wait for the build.", timestamp: now - 2, author: author("user", USER, "Test User") },
    ],
    has_more: false,
    oldest_timestamp: now - 60,
  }),
  "GET /api/chat/tool-calls": () => ({
    events: [{
      turn_id: TURN, message_id: MESSAGE, message_role: "user", message_timestamp: now - 60, bot_id: BOT, user_id: USER,
      created_at: new Date((now - 60) * 1000).toISOString(), turn_ended_at: new Date((now - 5) * 1000).toISOString(), tool_call_count: FINISHED.length,
      tool_calls: FINISHED.map(({ id, ...call }, index) => ({
        index, iteration: 1, call_id: id, tool_use_id: id, provider: "claude-code", text_offset: 0,
        started_at: now - 50 + index, duration_ms: 1200, status: "completed", ...call, label: undefined,
      })),
    }],
  }),
});

const args = process.argv.slice(2);
const shots = args.includes("--shots") ? args[args.indexOf("--shots") + 1] : null;
const started = Date.now();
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
try {
  for (const width of WIDTHS) await checkWidth(width);
} finally {
  await browser.close();
  await server.close();
}
console.log(`tool card line: ${failures.length ? `FAIL (${failures.length})` : "pass"} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
for (const failure of failures) console.log(`  ✗ ${failure}`);
process.exit(failures.length ? 1 : 0);

async function checkWidth(width) {
  const context = await browser.newContext({ viewport: { width, height: HEIGHT }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await context.newPage();
  // The strip folds away on phones until opened; it narrows what's readable.
  await page.addInitScript(() => localStorage.setItem("bawthub-right-panel-hidden", "false"));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:\d+\/(?!v1\/))/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await openChat(page, width, pageErrors);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1500);

  if (shots) {
    // The newest messages show first; the finished cards are above them.
    // A real wheel first, or the chat keeps itself pinned to the bottom.
    await page.mouse.move(width / 3, HEIGHT / 2);
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(300);
    await page.locator('[data-scroll-anchor^="tool:"]').first().evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${shots}/tool-card-line-${width}.png` });
  }
  const { cards, rail } = await page.evaluate(measure);
  if (!rail) failures.push(`${width}px: the bot strip is not showing, so the cards aren't at their real width`);
  for (const { label, name, id } of CALLS) {
    const card = cards.find((c) => c.key.endsWith(id));
    const problems = card ? judge(card, rail, width) : ["card not found"];
    console.log(`${problems.length ? "✗" : "✓"} ${width}px ${label}: header ${card ? Math.round(card.head.height) : "?"}px, card ${card ? Math.round(card.box.width) : "?"}px wide`);
    for (const problem of problems) failures.push(`${name} (${label}) at ${width}px: ${problem}`);
  }
  await context.close();
}

async function openChat(page, width, pageErrors) {
  const cards = page.locator('[data-scroll-anchor^="tool:"]');
  const settled = (count) => page.waitForFunction((n) => document.querySelectorAll('[data-scroll-anchor^="tool:"]').length >= n, count, { timeout: 30_000 });
  // Vite may reload once while it optimizes dependencies on a cold cache.
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto(`${origin}/chat/${BOT}`);
      await settled(FINISHED.length);
      // The running call belongs to a live turn, so it arrives on the app stream,
      // which has to be open to carry it.
      for (let waited = 0; !fx.streamCount(); waited += 100) {
        if (waited >= 30_000) throw new Error("the app stream never opened");
        await page.waitForTimeout(100);
      }
      emitRunning();
      await settled(CALLS.length);
      return;
    } catch {
      if (shots) await page.screenshot({ path: `${shots}/tool-card-line-${width}-failed.png` });
      if (attempt === 2) throw new Error(`${width}px: expected ${CALLS.length} tool cards, found ${await cards.count()}; page errors: ${pageErrors.slice(0, 3).join(" | ") || "none"}`);
    }
  }
}

function emitRunning() {
  const turn = { turn_id: "fixture-live-turn", bot_id: BOT, user_id: USER, trigger_message_id: LIVE_MESSAGE };
  fx.emit({ _type: "turn_start", ...turn, assistant_message_id: "fixture-live-reply" });
  const lead = "Waiting on the build.";
  fx.emit({ _type: "text_delta", bot_id: BOT, user_id: USER, turn_id: turn.turn_id, delta: lead, text_offset: 0, ts: Date.now() / 1000 });
  for (const call of CALLS.filter((c) => c.status === "pending")) {
    fx.emit({ _type: "tool_event", event: "tool_start", ...turn, tool_name: call.name, arguments: call.arguments, call_id: call.id, tool_use_id: call.id, iteration: 1, provider: "claude-code", ts: Date.now() / 1000, text_offset: lead.length });
  }
}

function judge(card, rail, width) {
  const problems = [];
  // One line: some y runs through every part. Boxes differ in height (chip,
  // text, icons), so compare spans, not centres or a fixed height.
  const top = card.parts.reduce((a, b) => (b.top > a.top ? b : a));
  const bottom = card.parts.reduce((a, b) => (b.bottom < a.bottom ? b : a));
  if (top.top >= bottom.bottom) problems.push(`takes more than one line: "${top.text}" sits below "${bottom.text}"`);
  if (card.under) problems.push(`takes more than one line: "${card.under}" sits under the header`);
  if (card.overflow > 1) problems.push(`header overflows sideways by ${card.overflow}px`);
  // The strip floats over the edge of the chat, so a card's own rim may tuck
  // under it; its text and buttons may not.
  const edge = rail ? Math.min(card.box.right, rail.left) : card.box.right;
  for (const part of card.parts) if (part.right > edge + 1) problems.push(`"${part.text}" runs ${Math.round(part.right - edge)}px ${edge < card.box.right ? "under the bot strip" : "past the card's edge"}`);
  if (card.summary < MIN_SUMMARY) problems.push(`summary is squeezed to ${Math.round(card.summary)}px (at least ${MIN_SUMMARY}px)`);
  if (card.box.right > width || card.box.left < 0) problems.push("card runs off the screen");
  return problems;
}

/** In the page: each card's box and the boxes of its header's visible leaves. */
function measure() {
  const plain = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
  const cards = [...document.querySelectorAll('[data-scroll-anchor^="tool:"]')].map((card) => {
    const head = card.querySelector(".tool-card-head");
    // An icon ends where its drawing ends: its box carries a transparent margin.
    const drawn = (el) => {
      const box = plain(el.getBoundingClientRect());
      if (el.tagName.toLowerCase() === "svg") box.right = Math.max(...[...el.children].map((shape) => shape.getBoundingClientRect().right));
      return box;
    };
    // A folder with no room wraps out of its path's one-line box, leaving the
    // file name (PathDetail). Anything else hidden that way is still a failure.
    const cutOff = (el) => {
      const { top, bottom } = el.getBoundingClientRect();
      for (let box = el.parentElement; box && box !== head; box = box.parentElement) {
        const edge = box.getBoundingClientRect();
        if (getComputedStyle(box).overflowY === "hidden" && (bottom <= edge.top + 1 || top >= edge.bottom - 1)) return true;
      }
      return false;
    };
    const droppedFolder = (el) => el.textContent.endsWith("/") && cutOff(el) && el.nextElementSibling && !cutOff(el.nextElementSibling);
    const parts = [...head.querySelectorAll("*")]
      .filter((el) => !droppedFolder(el))
      .filter((el) => el.tagName.toLowerCase() === "svg" || (!el.closest("svg") && [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())))
      .map((el) => ({ ...drawn(el), text: el.textContent.trim().slice(0, 40) || el.closest("button")?.getAttribute("aria-label") || "icon" }))
      .filter((part) => part.width > 0 && part.height > 0);
    const summary = head.querySelector("[data-tool-header-summary], [data-tool-inline-path]");
    // A running card's preview body is content, not part of the row.
    const under = [...card.children].find((el) => el !== head && !el.matches(".tool-card-body, .tool-card-body *") && el.getBoundingClientRect().height > 0 && el.textContent.trim());
    return {
      key: card.dataset.scrollAnchor, box: plain(card.getBoundingClientRect()), head: plain(head.getBoundingClientRect()),
      overflow: head.scrollWidth - head.clientWidth, parts, summary: summary?.getBoundingClientRect().width ?? 0, under: under?.textContent.trim().slice(0, 40) ?? null,
    };
  });
  const rail = document.querySelector("[data-app-bot-rail]")?.getBoundingClientRect();
  return { cards, rail: rail && rail.width > 0 && rail.left < innerWidth ? plain(rail) : null };
}
