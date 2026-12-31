// TASK-4823: a dictation that sends by itself shows its status and Cancel in
// space the composer already has. At every step the box, the row, Send's place
// and Stop keep their size, with and without a reply running, so the messages
// above never move; and Cancel, a file or typing keeps the words as a draft.
// The microphone and the speech server are faked in the page.
// Run: node scripts/browser-checks/run.mjs dictation-auto-send
import { useChatStore } from "../chat/useChatStore";
import { useChatUiStore } from "../chat/useChatUiStore";
import { publishLiveTurnUsage } from "../chat/usage/liveTurnUsage";

const BOT = "alpha";
const TURN = "dictation-fixture-turn";
const WORDS = "move the design review to three and tell sam that jo is joining from the other office and ask whether the room still works for five people";
const FINAL = "Move the design review to 3 and tell Sam that Jo is joining from the other office, and ask whether the room still works for five people.";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const shot = (label: string) => (window as unknown as { __shot: (label: string) => Promise<void> }).__shot(label);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.offsetWidth > 0);
const one = (selector: string) => all(selector)[0];
async function until(what: () => unknown, name: string, more?: () => string) {
  for (const end = performance.now() + 8000; performance.now() < end; await wait(20)) if (what()) return;
  throw new Error(`never happened: ${name}${more ? ` (${more()})` : ""}`);
}

class FakeSpeech extends EventTarget {
  static last: FakeSpeech;
  readyState = 1;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) { super(); FakeSpeech.last = this; setTimeout(() => this.frame("ready"), 0); }
  frame(type: string, more: object = {}) { this.onmessage?.({ data: JSON.stringify({ type, ...more }) }); }
  send(data: unknown) { if (typeof data === "string" && data.includes("stop")) setTimeout(() => this.frame("done", { text: FINAL }), 0); }
  close() { this.readyState = 3; }
}

const go = async (path: string) => {
  window.history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await wait(800);
};
const box = () => one("[data-chat-composer]") as HTMLTextAreaElement;
const mic = () => one('button[aria-label="Dictate"], button[aria-label="Stop dictation"]') as HTMLButtonElement;
const cancel = () => one('button[aria-label^="Cancel automatic send"]');
const stopButton = () => one("[data-composer-middle] button[aria-label*='Stop']");
const slot = () => one("[data-auto-send-status]");
const status = () => slot()?.querySelector<HTMLElement>("span")?.textContent ?? "";
const rect = (el?: HTMLElement) => { const r = el?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 2) / 2).join(" ") : "none"; };
const setDraft = async (text: string) => { useChatUiStore.getState().setDraft(BOT, text); await wait(80); };

/** Everything that may not move: the box, both rows, Send's place, Stop, and the row's own buttons. */
function layout() {
  const panel = one(".composer-glass-panel");
  const send = cancel() ?? one("[data-composer-text-row] > div:last-child button");
  return {
    panel: rect(panel), text: rect(box()), row: rect(one("[data-composer-controls]")), send: rect(send), stop: rect(stopButton()),
    buttons: [...one("[data-composer-controls]").querySelectorAll<HTMLElement>("button")].filter((b) => b.offsetWidth > 0).map(rect).join(" | "),
  };
}
const moved = (before: ReturnType<typeof layout>, after: ReturnType<typeof layout>) =>
  (Object.keys(before) as (keyof typeof before)[]).filter((key) => before[key] !== after[key]).map((key) => `${key}: ${before[key]} → ${after[key]}`);
/** Text cut off by its own box. */
const clipped = (el?: HTMLElement) => !!el && el.scrollWidth > el.clientWidth + 1;

async function run(label: string, running: boolean) {
  const checks: Record<string, boolean> = {};
  const detail: Record<string, unknown> = {};
  const store = useChatStore.getState();
  if (running) store.addActiveTurn(BOT, TURN);
  await setDraft("");
  await wait(300);
  const empty = layout();
  const manual = async (text: string) => { await setDraft(text); const at = layout(); await setDraft(""); return at; };
  const drafted = await manual(FINAL);
  const compare = (step: string, base: ReturnType<typeof layout>) => {
    const changes = moved(base, layout());
    checks[`${step}: nothing moves`] = changes.length === 0;
    if (changes.length) detail[step] = changes;
    checks[`${step}: Cancel fits`] = !!cancel() && !clipped(cancel());
    detail[`${step} shows`] = `${status() || "-"} / ${cancel()?.textContent}`;
  };
  mic().click();
  await until(cancel, "listening");
  await wait(150);
  compare("listening", empty);
  await shot(`${label}-1-listening`);
  for (const text of WORDS.split(" ")) FakeSpeech.last.frame("word", { text });
  FakeSpeech.last.frame("checking");
  await wait(150);
  const saysChecking = status();
  checks["checking: Cancel fits"] = !clipped(cancel());
  detail["checking shows"] = saysChecking || "-";
  FakeSpeech.last.frame("review", { text: FINAL, seconds: 3 });
  await wait(150);
  compare("counting", drafted);
  checks["the countdown is on screen"] = /3s/.test(status() + cancel()?.textContent);
  await shot(`${label}-2-counting`);
  await until(() => /1s/.test(status() + cancel()?.textContent), "1s");
  compare("last second", drafted);
  cancel()!.click();
  await until(() => !cancel(), "cancelled");
  await until(() => mic()?.getAttribute("aria-label") === "Dictate", "mic off");
  await wait(150);
  checks["Cancel keeps the draft"] = box().value === FINAL;
  const after = moved(drafted, layout());
  checks["after Cancel: as if typed"] = after.length === 0;
  if (after.length) detail.after = after;
  await shot(`${label}-3-cancelled`);
  await setDraft("");
  if (running) store.removeActiveTurn(BOT, TURN);
  await wait(200);
  return { name: label, ok: Object.values(checks).every(Boolean), checks, detail };
}

export async function verifyDictationAutoSend() {
  const Real = { WebSocket: window.WebSocket, fetch: window.fetch, mic: navigator.mediaDevices?.getUserMedia };
  const sends: string[] = [];
  const posts: string[] = [];
  window.WebSocket = new Proxy(Real.WebSocket, {
    construct: (target, args: [string]) => String(args[0]).includes("/stt/dictate") ? new FakeSpeech(String(args[0])) : new target(...args),
  });
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (init?.method === "POST") posts.push(url.pathname);
    if (init?.method === "POST" && url.pathname === "/api/chat") { sends.push(String(init.body)); return new Response(new ReadableStream()); }
    if (url.pathname === "/api/chat/turn-logs" && url.searchParams.has("active_only")) return Response.json({ turns: [] });
    return Real.fetch(input, init);
  };
  const silence = () => new AudioContext().createMediaStreamDestination().stream;
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => silence();
  const results = [];
  const checks: Record<string, boolean> = {};
  try {
    // Off, as it ships: today's dictation, today's composer.
    await until(mic, "the mic");
    mic().click();
    await until(() => mic()?.getAttribute("aria-label") === "Stop dictation", "dictating");
    checks["off: no Cancel, no status, no auto"] = !cancel() && !slot() && !/auto/.test(FakeSpeech.last.url);
    mic().click();
    await until(() => mic()?.getAttribute("aria-label") === "Dictate", "stopped");
    await setDraft("");

    await go("/voice/voices");
    const toggle = () => one('button[role="switch"][aria-label="Send after I stop speaking"]');
    await until(toggle, "the switch");
    checks["the switch starts off"] = toggle().getAttribute("aria-checked") === "false";
    await shot("settings-off");
    toggle().click();
    await until(() => toggle().getAttribute("aria-checked") === "true", "switched on");
    await shot("settings-on");
    await go(`/chat/${BOT}`);
    await until(mic, "the mic again");

    // The context ring takes its share of the row, as in any real chat.
    publishLiveTurnUsage({
      botId: BOT, turnId: "dictation-fixture-usage", userMessageId: `${BOT}-m28`, model: "fixture", updatedAt: Date.now(),
      usage: { input_tokens: 128_400, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 900, resident_tokens: 128_400, resident_source: "provider", usage_status: "final", context_window: 200_000 },
    });
    await wait(200);
    checks["the context ring shows"] = /128/.test(one("[data-composer-middle]").textContent ?? "");
    results.push(await run("idle", false), await run("replying", true));

    // A narrower box, a 360 px phone, and a narrow pane in split screen.
    const root = one("[data-composer-root]");
    for (const width of [320, 360, 420]) {
      if (window.innerWidth < width) continue;
      root.style.width = `${width}px`;
      await wait(200);
      results.push(await run(`${width}px-idle`, false), await run(`${width}px-replying`, true));
      root.style.width = "";
    }

    // A row with no room even for "3s", as when a reply is also being read aloud.
    const filler = document.createElement("div");
    filler.style.cssText = "flex: 1 0 100%; height: 1px";
    const middle = one("[data-composer-middle]");
    middle.style.overflow = "hidden";
    middle.append(filler);
    mic().click();
    await until(cancel, "listening");
    FakeSpeech.last.frame("word", { text: "Ship it." });
    FakeSpeech.last.frame("review", { text: "Ship it.", seconds: 3 });
    await wait(300);
    checks["no room: Cancel counts down"] = status() === "" && cancel()?.textContent === "✕ 3s" && !clipped(cancel());
    await shot("no-room");
    filler.remove();
    middle.style.overflow = "";
    const before = sends.length;
    FakeSpeech.last.frame("done", { text: "Ship it.", send: true });
    await wait(300);
    checks["done right behind the review: still time to cancel"] = sends.length === before && !!cancel();
    await until(() => sends.length > before, "sent by itself", () => `box: ${JSON.stringify(box().value)}, mic: ${mic()?.ariaLabel}, cancel: ${!!cancel()}, posts: ${posts.slice(-5)}, page: ${document.body.innerText.slice(-400)}`);
    checks["sent once, as the final wording"] = sends.length === before + 1 && sends[before].includes("Ship it.") && !cancel();
  } finally {
    Object.assign(window, { WebSocket: Real.WebSocket, fetch: Real.fetch });
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = Real.mic;
  }
  return { ok: Object.values(checks).every(Boolean), results: [...results, { name: "whole flow", checks }] };
}
