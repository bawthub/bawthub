// TASK-5029: messages from other bots and the system wait in a dock on the chat
// bar; the user's own stay in the chat. On the real page, fed through the real
// event handler: the dock never opens by itself, and the chat bar, the dock's
// own bar and the list under a finger hold still while messages come and go.
// Run: node scripts/browser-checks/run.mjs queue-dock
import { useAppStore } from "@/lib/useAppStore";
import { canonicalMessageAuthor } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { useOrdinaryQueuedDeliveries } from "../turns/ordinaryQueuedDeliveries";
import { useStartingOrdinaryTurns } from "../turns/startingQueuedTurns";
import { handleInterBotDelivery } from "../unifiedInterBotDeliveryHandler";
import type { InterBotDeliveryEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";

const BOT = "alpha";
const shot = (label: string) => (window as unknown as { __shot: (label: string) => Promise<void> }).__shot(label);
const frames = async (count = 12) => { for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame); };
const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
const near = (a: number, b: number) => Math.abs(a - b) <= 1;
const rect = (el: Element | null) => el?.getBoundingClientRect() ?? new DOMRect(NaN, NaN);

const SENDERS = [
  { entity_type: "bot", entity_id: "beta", display_name: "Beta", color: "amber", status: "canonical" },
  { entity_type: "system", entity_id: "system", display_name: "System", status: "canonical" },
  { entity_type: "bot", entity_id: "gamma", display_name: "Gamma with a much longer name", color: "emerald", status: "canonical" },
  { entity_type: "bot", entity_id: "gamma-2", display_name: "Gamma with a much longer twin", color: "emerald", status: "canonical" },
];
const ID = (name: string) => `queue-dock-${name}`;
let clock = Date.now() / 1000 - 60;
let revision = 0;
const used = new Set<string>();
const event = (name: string, status: InterBotDeliveryEvent["status"], extra: object) => {
  used.add(name);
  handleInterBotDelivery({ _type: "inter_bot_delivery", delivery_id: ID(`delivery-${name}`), status, sender_bot_id: "beta", target_bot_id: BOT, bot_id: BOT,
    attempt_count: 0, revision: ++revision, ts: ++clock, ...extra } as InterBotDeliveryEvent);
};
const TURN = { kind: "turn_running", gate: null };
/** As the backend delivers one from a bot or the system. */
const theirs = (name: string, { sender = 0, text = `${name}: the nightly build passed and the report is ready to read whenever you have a moment.`, wait = TURN as object, status = "QUEUED" as const } = {}) =>
  event(name, status, { user_id: "operator", ordinary_chat: false, wait_reason: wait, held_message: { message_id: ID(name), user_id: "operator", session_id: null,
    text: SENDERS[sender].entity_type === "bot" ? `Message from bot '${SENDERS[sender].entity_id}': ${text}` : text, author: SENDERS[sender] } });
const mine = (name: string) => {
  useChatStore.getState().upsertMessage(BOT, { id: ID(name), role: "user", content: `${name}: my own words`, timestamp: clock, animate: false,
    author: canonicalMessageAuthor("user", useAppStore.getState().selectedUser) } as Message);
  event(name, "QUEUED", { user_id: "operator", ordinary_chat: true, user_message_id: ID(name), wait_reason: TURN });
};
const gone = (name: string) => event(name, "CANCELLED", { user_id: "operator", ordinary_chat: false });

export async function verifyQueueDock() {
  const dock = () => find("[data-queue-dock]");
  const bar = () => find<HTMLButtonElement>("[data-queue-dock] > button")!; // null without a dock
  const list = () => (bar()?.previousElementSibling ?? null) as HTMLElement | null;
  const rows = () => [...document.querySelectorAll<HTMLElement>("[data-queue-row]")].map((row) => row.dataset.queueRow!.slice(ID("").length));
  const row = (name: string) => find(`[data-queue-row="${ID(name)}"]`)!;
  const panel = () => find("[data-composer-column] .composer-glass-panel")!;
  const chat = () => find(".chat-transcript")!;
  const inChat = (name: string) => chat().innerText.includes(`${name}: `);
  const pane = find(".chat-history-pane")!;
  const checks: Record<string, boolean> = {};
  const before = useChatStore.getState().bots[BOT]?.messages ?? [];
  useChatStore.getState().addActiveTurn(BOT, "queue-dock-turn");
  try {
    await frames();
    const composer = rect(panel());
    /** The chat bar where it always is, the dock's bar right on top of it, nothing cut off sideways. */
    const holds = () => near(rect(panel()).top, composer.top) && near(rect(panel()).bottom, composer.bottom)
      && (!dock() || near(rect(bar()).bottom, rect(panel()).top) && near(rect(dock()).left, rect(panel()).left) && near(rect(dock()).right, rect(panel()).right))
      && (!list() || list()!.scrollWidth <= list()!.clientWidth);

    mine("mine-1");
    await frames(70); // its row waits a second at most
    checks["only my own waits: no dock, and it is in the chat"] = !dock() && inChat("mine-1");
    theirs("b1");
    await frames();
    checks["one arrives: one closed bar with its sender and words"] = bar().getAttribute("aria-expanded") === "false" && /^1 queued/.test(bar().innerText) && /beta/i.test(bar().innerText) && /b1: the nightly/.test(bar().innerText);
    checks["mine stays in the chat, theirs isn't there"] = inChat("mine-1") && !inChat("b1");
    checks["the bar joins the chat bar"] = holds() && getComputedStyle(panel()).borderTopLeftRadius === "0px" && rect(bar()).height === 46;
    await shot("1-closed");
    theirs("s1", { sender: 1 });
    mine("mine-2");
    theirs("g1", { sender: 2, text: `g1: ${"a long report line. ".repeat(60)}` });
    theirs("b2", { wait: { kind: "live_call", gate: null } });
    await frames();
    checks["it counts theirs only and never opens by itself"] = /4 queued/.test(bar().innerText) && !list() && holds();
    await shot("4-closed");

    bar().focus();
    bar().click();
    await frames();
    checks["it lists theirs in order"] = rows().join() === "b1,s1,g1,b2" && holds();
    checks["every row is one of four in sight"] = rows().every((name) => rect(row(name)).bottom <= rect(list()).bottom + 1) || list()!.scrollHeight > list()!.clientHeight;
    checks["the chat keeps its room"] = rect(chat()).height >= Math.min(160, pane.clientHeight * 0.25) - 1;
    await shot("4-open");
    const listTop = rect(list()).top;
    const barTop = rect(bar()).top;
    const still = () => holds() && near(rect(list()).top, listTop) && near(rect(bar()).top, barTop);
    theirs("b3");
    await frames();
    checks["one arriving while it is open moves nothing"] = still() && rows().at(-1) === "b3";
    const next = rect(row("b1")).top;
    gone("b1");
    event("mine-1", "CANCELLED", { user_id: "operator", ordinary_chat: true, user_message_id: ID("mine-1") });
    await frames();
    checks["one of each cancelled: the next takes its place and the bars hold still"] = still() && rows().join() === "s1,g1,b2,b3" && near(rect(row("s1")).top, next);
    event("mine-2", "DELIVERED", { user_id: "operator", ordinary_chat: true, user_message_id: ID("mine-2"), delivery_mode: "steer" });
    event("s1", "DELIVERED", { user_id: "operator", ordinary_chat: false, delivery_mode: "steer" });
    await frames();
    checks["one of each sent: both are in the chat"] = still() && inChat("mine-2") && inChat("s1") && !rows().includes("s1");

    row("g1").querySelector("button")!.click();
    await frames();
    checks["one opened in full can be read from its start"] = holds() && rect(row("g1")).top >= rect(list()).top - 1 && row("g1").innerText.length > 1000;
    await shot("one-in-full");
    row("g1").querySelector("button")!.click();
    theirs("b2", { status: "STEERING" as never, wait: undefined as never });
    theirs("b3", { wait: { kind: "system_hold", gate: "freeze" } });
    await frames();
    checks["each says what it waits for"] = /After current turn/.test(row("g1").innerText) && /After current step/.test(row("b2").innerText) && /System frozen/.test(row("b3").innerText);
    await shot("states");

    for (let i = 4; i <= 12; i++) theirs(`b${i}`, { sender: i === 6 ? 3 : i % 3 });
    await frames();
    checks["twelve scroll inside it"] = rows().length === 12 && still() && list()!.scrollHeight > list()!.clientHeight * 2;
    list()!.scrollTop = 1e6;
    await frames(3);
    checks["the last one is reachable, buttons and all"] = rect(row("b12")).bottom <= rect(list()).bottom + 1;
    await shot("12-open");

    // Split screen, the Fold and a small phone: the dock follows its own width.
    for (const width of [345, 380, 600, 720]) {
      if (width >= window.innerWidth) continue;
      pane.style.width = `${width}px`;
      await frames();
      const inside = [...list()!.querySelectorAll("button")].every((button) => rect(button).right <= rect(list()).right && rect(button).left >= rect(list()).left);
      checks[`a ${width}px chat cuts nothing off`] = list()!.scrollWidth <= list()!.clientWidth && inside && near(rect(bar()).bottom, rect(panel()).top);
      checks[`a ${width}px chat keeps some of every message in sight`] = [...list()!.querySelectorAll("article > button > span:nth-child(2)")].every((text) => rect(text).width >= 40);
      await shot(`pane-${width}`);
      // Two senders whose names start alike: each opened one shows its whole name.
      const twins = ["b5", "b6"];
      const toggle = () => twins.forEach((name) => row(name).querySelector("button")!.click());
      toggle();
      await frames();
      list()!.scrollTop += rect(row("b5")).top - rect(list()).top;
      await frames(3);
      checks[`a ${width}px chat shows an opened one's whole name`] = list()!.scrollWidth <= list()!.clientWidth && twins.every((name) => {
        const [sender, text] = row(name).querySelectorAll<HTMLElement>(":scope > button > span");
        const chevron = rect(row(name).querySelector(":scope > button > svg"));
        return sender.innerText.toLowerCase().includes(SENDERS[name === "b5" ? 2 : 3].display_name.toLowerCase()) && !sender.querySelector(".truncate")
          && sender.scrollWidth <= sender.clientWidth && rect(sender).right <= chevron.left && rect(text).width >= 120;
      });
      await shot(`names-${width}`);
      toggle();
      await frames();
    }
    pane.style.width = "";
    await frames();

    row("g1").querySelector("button")!.focus({ preventScroll: true });
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await frames();
    checks["Escape closes it onto its bar"] = !list() && document.activeElement === bar() && holds();
    bar().click();
    await frames();
    for (const name of rows()) gone(name);
    await frames();
    checks["emptied while open, it says so until it is closed"] = /No messages waiting/.test(dock()?.innerText ?? "") && holds();
    await shot("0-open");
    bar().click();
    await frames();
    checks["closed and empty, it is gone and the chat bar is round again"] = !dock() && getComputedStyle(panel()).borderTopLeftRadius !== "0px" && holds();
  } finally {
    pane.style.width = "";
    for (const name of used) {
      useOrdinaryQueuedDeliveries.getState().retire(ID(name), ID(`delivery-${name}`));
      useStartingOrdinaryTurns.getState().end(ID(name), ID(`delivery-${name}`));
    }
    useChatStore.getState().removeActiveTurn(BOT, "queue-dock-turn");
    useChatStore.getState().setMessages(BOT, before);
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
