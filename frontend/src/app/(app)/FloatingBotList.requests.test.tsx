import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";
import React, { act } from "react";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";
import type { BotSlug } from "@/lib/botSlug";

const win = new Window({ url: "http://localhost/tasks/all" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  localStorage: { configurable: true, value: win.localStorage },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  Event: { configurable: true, value: win.Event },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  ResizeObserver: { configurable: true, value: win.ResizeObserver },
  getComputedStyle: { configurable: true, value: win.getComputedStyle.bind(win) },
  requestAnimationFrame: { configurable: true, value: win.requestAnimationFrame.bind(win) },
  cancelAnimationFrame: { configurable: true, value: win.cancelAnimationFrame.bind(win) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const hidden = ["bot_b"];
const preferences = {
  loading: false,
  get: <T,>(key: string, fallback: T): T => key === "bawthub-hidden-bots" ? hidden as T : fallback,
  set() {},
};
mock.module("@/lib/preferences", { namedExports: { usePreferences: () => preferences } });
const emptyIds = new Set<string>();
mock.module("../chat/stream/useStreamingBotIds", { namedExports: { useStreamingBotIds: () => emptyIds } });
mock.module("../chat/stream/ChatStreamContext", {
  namedExports: {
    useChatStream: () => ({ streams: {} }),
    useChatStreamActions: () => ({ cancelStream() {} }),
    useChatStreamSummary: () => ({ streamingBotIds: emptyIds }),
  },
});

let FloatingBotList: typeof import("./FloatingBotList").default;
let requestBotActions: typeof import("./botActionsRequest").requestBotActions;
let createRoot: typeof import("react-dom/client").createRoot;
let modal: typeof import("@/lib/useTaskModalStore").useTaskModalStore;
let chat: typeof import("../chat/useChatStore").useChatStore;
let invalidateTaskQueries: typeof import("../tasks/taskChangedEvents").invalidateTaskQueries;
before(async () => {
  notifyManager.setScheduler(queueMicrotask);
  ({ useTaskModalStore: modal } = await import("@/lib/useTaskModalStore"));
  ({ useChatStore: chat } = await import("../chat/useChatStore"));
  ({ invalidateTaskQueries } = await import("../tasks/taskChangedEvents"));
  ({ default: FloatingBotList } = await import("./FloatingBotList"));
  ({ requestBotActions } = await import("./botActionsRequest"));
  ({ createRoot } = await import("react-dom/client"));
});
let root: Root | null = null;
let client: QueryClient | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  client?.clear();
  client = null;
  document.body.replaceChildren();
  win.localStorage.clear();
});
// The rail starts expanded by default; these tests start from a saved collapse.
beforeEach(() => win.localStorage.setItem("floating-bots-expanded", "false"));
after(() => win.happyDOM.close());

async function render(
  props: { visible?: boolean; actionsOnly?: boolean } = {}, includeHomeHost = false,
  anchored?: React.ComponentProps<typeof FloatingBotList>["anchored"],
  enableTasks = false,
  path = "/tasks/all",
) {
  if (!root) {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
    if (enableTasks) client.setQueryDefaults(["bot-action-tasks"], { enabled: true });
    client.setQueryData(["bots"], [
      { slug: "bot_a", name: "Bot A", avatar: "A", color: "sky", agent_backend: "claude-code" },
      { slug: "bot_b", name: "Bot B", avatar: "B", color: "sky", agent_backend: "claude-code" },
    ]);
  }
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <QueryClientProvider client={client!}>
          <FloatingBotList {...props} />
          {includeHomeHost && <FloatingBotList actionsOnly />}
          {anchored && <FloatingBotList anchored={anchored} />}
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
}

for (const [path, expected] of [["/chat/bot_b", "bot_b"], ["/chat/bot_b/thread", "bot_b"], ["/chat/history", "bot_a"]]) {
  test(`rail selection on ${path} with a different saved bot`, async () => {
    const { useAppStore } = await import("@/lib/useAppStore");
    const previous = useAppStore.getState().selectedBot;
    const previouslyHidden = hidden.splice(0); // Both choices must be visible for this comparison.
    try {
      useAppStore.getState().setSelectedBot("bot_a");
      await render({}, false, undefined, false, path);
      const selected = document.querySelectorAll('[data-bot-slug] [aria-label$=", selected"]');
      assert.equal(selected.length, 1);
      assert.equal(selected[0].closest("[data-bot-slug]")?.getAttribute("data-bot-slug"), expected);
    } finally {
      hidden.push(...previouslyHidden);
      await act(async () => { useAppStore.getState().setSelectedBot(previous); });
    }
  });
}

test("a bot is called idle only once the running turns are known", async () => {
  const { useRunningTurnsKnown } = await import("@/lib/runningTurnsKnown");
  const label = () => document.querySelector('[data-bot-slug="bot_a"] [aria-label^="Bot A —"]')?.getAttribute("aria-label");
  try {
    await render({}, false, undefined, false, "/chat/bot_a");
    assert.equal(label(), "Bot A — checking…, selected");
    await act(async () => { useRunningTurnsKnown.setState({ known: true }); });
    assert.equal(label(), "Bot A — idle, selected");
  } finally {
    await act(async () => { useRunningTurnsKnown.setState({ known: false }); });
  }
});

async function request(slug = "bot_a") {
  let handled = false;
  await act(async () => {
    handled = requestBotActions(slug as BotSlug, document.body);
  });
  return handled;
}

async function toggle() {
  const button = document.querySelector('button[aria-label="Expand bot list"], button[aria-label="Collapse bot list"]');
  assert.ok(button);
  await act(async () => { button.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as unknown as Event); });
}

function cards() { return document.querySelectorAll("[data-bot-action-card]"); }

test("collapsed rail does not consume rendered or hidden-bot requests; expanding restores one responder", async () => {
  await render();
  assert.ok(document.querySelector('[data-bot-slug="bot_a"]'), "collapsed rail items remain mounted");
  assert.equal(await request(), false);
  assert.equal(await request("bot_b"), false, "collapsed rail must not summon a hidden bot either");
  assert.equal(cards().length, 0);
  await toggle();
  assert.equal(await request(), true);
  assert.equal(cards().length, 1);
  assert.equal(cards()[0].getAttribute("data-bot-action-card"), "bot_a");
  await toggle();
  assert.equal(cards().length, 0, "collapse removes the portalled card immediately");
  assert.equal(await request(), false);
  await toggle();
  assert.equal(cards().length, 0, "expanding must not revive the old card");
  assert.equal(await request("bot_b"), true, "expanded rail still summons hidden bots");
  assert.equal(cards().length, 1);
  assert.equal(cards()[0].getAttribute("data-bot-action-card"), "bot_b");
  await toggle();
  assert.equal(cards().length, 0, "collapse also removes a summoned card");
});

test("an expanded but off-screen rail releases requests and its portal until visible again", async () => {
  win.localStorage.setItem("floating-bots-expanded", "true");
  await render();
  assert.equal(await request(), true);
  assert.equal(cards().length, 1);
  await render({ visible: false });
  assert.equal(cards().length, 0);
  assert.equal(await request(), false);
  assert.equal(await request("bot_b"), false);
  await render({ visible: true });
  assert.equal(cards().length, 0);
  assert.equal(await request(), true);
  assert.equal(cards().length, 1);
});

test("Home's intentional action-only host answers once while the collapsed rail stays silent", async () => {
  await render({}, true);
  assert.equal(await request(), true);
  assert.equal(cards().length, 1);
  assert.equal(await request("bot_b"), true, "Home can still open actions for a hidden rail bot");
  assert.equal(cards().length, 1);
  assert.equal(cards()[0].getAttribute("data-bot-action-card"), "bot_b");
});

test("controlled anchors reuse the shared card without answering unrelated rail requests", async () => {
  const portal = document.body.appendChild(document.createElement("div"));
  const trigger = portal.appendChild(document.createElement("button"));
  const anchor = { left: 100, top: 100, right: 160, bottom: 160, width: 60, height: 60 };
  const dismissed: number[] = [];
  await render({}, false, {
    card: { id: 7, slug: "bot_b" as BotSlug, anchor, trigger, portal, focusCard: true },
    onDismiss: (id) => dismissed.push(id),
  });
  assert.equal(cards().length, 1, "hidden bot opens with the rail collapsed");
  const card = cards()[0];
  assert.equal(card.getAttribute("data-bot-action-card"), "bot_b");
  assert.ok(card.parentElement === portal, "card is inside the requested portal");
  assert.match(card.textContent ?? "", /Open chat.*Conversations.*View tasks.*Edit bot.*Quick reply/s);
  assert.equal(document.activeElement?.textContent, "Open chat");
  assert.equal(await request(), false);
  assert.equal(cards().length, 1);
  const escape = new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  await act(async () => { document.activeElement?.dispatchEvent(escape as unknown as Event); });
  assert.equal(escape.defaultPrevented, true, "Escape is consumed before a parent fullscreen dialog can close");
  assert.deepEqual(dismissed, [7]);
  assert.equal(cards().length, 0);
  assert.ok(document.activeElement === trigger, "Escape restores focus to the anchor");
});

const emptyTasks = { current: null, assigned: [], turnLinkAvailable: true };
const sampleTask = { id: "test-row", shortId: "TASK-42", title: "Review task popup", status: "WAITING" };

async function settleQueries() {
  await act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
}

test("only an open card fetches; a late response from the previous bot is aborted and never shown", async (t) => {
  const late = Promise.withResolvers<Response>();
  const fetchMock = t.mock.method(globalThis, "fetch", (url: string, init?: RequestInit) => {
    assert.ok(init?.signal, "the task request is cancellable");
    return url.endsWith("bot=bot_a") ? late.promise : Promise.resolve(Response.json(emptyTasks));
  });
  await render({}, true, undefined, true);
  assert.equal(fetchMock.mock.callCount(), 0);
  await request();
  assert.match(cards()[0].textContent ?? "", /Loading tasks/);
  const init = fetchMock.mock.calls[0].arguments[1] as RequestInit;
  assert.equal(init.signal?.aborted, false);
  await request("bot_b");
  await settleQueries();
  assert.equal(init.signal?.aborted, true);
  assert.equal(cards()[0].getAttribute("data-bot-action-card"), "bot_b");
  assert.match(cards()[0].textContent ?? "", /No open assignments/);
  late.resolve(Response.json({ ...emptyTasks, assigned: [sampleTask] }));
  await settleQueries();
  assert.doesNotMatch(cards()[0].textContent ?? "", /TASK-42/);
  assert.deepEqual(fetchMock.mock.calls.map((call) => call.arguments[0]), [
    "/api/tasks/fleet/assigned?bot=bot_a", "/api/tasks/fleet/assigned?bot=bot_b",
  ]);
});

test("the shared card labels current and assigned rows, updates on turn/task events, and opens task detail", async (t) => {
  const current = { ...sampleTask, id: "current-row", shortId: "TASK-43", status: "IN_PROGRESS" };
  let payload = { ...emptyTasks, current, assigned: [sampleTask] };
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json(payload));
  win.localStorage.setItem("floating-bots-expanded", "true");
  await render({}, false, undefined, true);
  await request();
  await settleQueries();
  assert.match(cards()[0].textContent ?? "", /TASK-43.*In Progress.*Current turn.*TASK-42.*Waiting/s);
  await act(async () => { chat.getState().addActiveTurn("bot_a", "next-turn"); });
  await settleQueries();
  assert.equal(fetchMock.mock.callCount(), 2);
  payload = { ...payload, current: { ...current, title: "Changed title" } };
  await act(async () => { invalidateTaskQueries(client!, new Set([current.id])); });
  await settleQueries();
  assert.match(cards()[0].textContent ?? "", /Changed title/);
  const row = [...cards()[0].querySelectorAll("button")].find((b) => b.textContent?.includes("TASK-42"));
  assert.ok(row);
  await act(async () => { row.click(); });
  assert.equal(modal.getState().taskId, sampleTask.id);
  assert.equal(cards().length, 0);
  chat.getState().removeActiveTurn("bot_a", "next-turn");
  modal.getState().closeTask();
});

test("resync replaces a pending first snapshot instead of reusing pre-change data", async (t) => {
  const old = Promise.withResolvers<Response>();
  const signals: (AbortSignal | null | undefined)[] = [];
  t.mock.method(globalThis, "fetch", (url: string, init?: RequestInit) => {
    assert.equal(url, "/api/tasks/fleet/assigned?bot=bot_a");
    signals.push(init?.signal);
    return signals.length === 1 ? old.promise : Promise.resolve(Response.json(emptyTasks));
  });
  await render({}, true, undefined, true);
  await request();
  await act(async () => { invalidateTaskQueries(client!, null); });
  await settleQueries();
  assert.equal(signals.length, 2);
  assert.equal(signals[0]?.aborted, true);
  old.resolve(Response.json({ ...emptyTasks, assigned: [sampleTask] }));
  await settleQueries();
  assert.match(cards()[0].textContent ?? "", /No open assignments/);
  assert.doesNotMatch(cards()[0].textContent ?? "", /TASK-42/);
});

test("task read failure is not reported as an idle bot", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 401 }));
  await render({}, true, undefined, true);
  await request();
  await settleQueries();
  assert.match(cards()[0].textContent ?? "", /Tasks unavailable/);
  assert.doesNotMatch(cards()[0].textContent ?? "", /No open assignments|TASK-42/);
});

test("a pointer tap on a bot releases focus so Enter reaches the composer; keyboard activation keeps it", async () => {
  win.localStorage.setItem("floating-bots-expanded", "true");
  await render();
  const button = document.querySelector<HTMLButtonElement>('[data-bot-slug="bot_a"] > button');
  assert.ok(button);
  button.focus();
  assert.ok(document.activeElement === button);
  await act(async () => {
    const init = { bubbles: true, button: 0, pointerId: 7, clientY: 10 };
    button.dispatchEvent(new win.PointerEvent("pointerdown", init) as unknown as Event);
    button.dispatchEvent(new win.PointerEvent("pointerup", init) as unknown as Event);
  });
  assert.ok(document.activeElement !== button, "tap must not leave focus on the bot circle");
  // Real touch order: pointerdown, pointerup, then the compat mousedown that
  // focuses the button, then click (detail 1). Focus must still end elsewhere.
  await act(async () => {
    const init = { bubbles: true, button: 0, pointerId: 8, clientY: 10 };
    button.dispatchEvent(new win.PointerEvent("pointerdown", init) as unknown as Event);
    button.dispatchEvent(new win.PointerEvent("pointerup", init) as unknown as Event);
    button.focus(); // what the browser's compat mousedown does
    button.dispatchEvent(new win.MouseEvent("click", { bubbles: true, detail: 1 }) as unknown as Event);
  });
  assert.ok(document.activeElement !== button, "touch tap's late mousedown focus must be released");
  button.focus();
  await act(async () => {
    button.dispatchEvent(new win.MouseEvent("click", { bubbles: true, detail: 0 }) as unknown as Event);
  });
  assert.ok(document.activeElement === button, "Tab+Enter activation keeps focus");
});

test("holding a bot opens its card and not its chat, on a phone that reports a mouse as its main pointer", async (t) => {
  const { useAppStore } = await import("@/lib/useAppStore");
  const previous = useAppStore.getState().selectedBot;
  win.localStorage.setItem("floating-bots-expanded", "true");
  try {
    useAppStore.getState().setSelectedBot("bot_z");
    await render();
    const button = document.querySelector<HTMLButtonElement>('[data-bot-slug="bot_a"] > button');
    assert.ok(button);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const init = { bubbles: true, button: 0, pointerId: 9, pointerType: "touch", clientY: 10 };
    const send = (type: string) => act(async () => {
      button.dispatchEvent(new win.PointerEvent(type, init) as unknown as Event);
    });
    await send("pointerdown");
    await send("contextmenu"); // Android's own, while the finger is down
    await act(async () => { t.mock.timers.tick(600); });
    await send("pointerup");
    assert.equal(cards().length, 1);
    assert.equal(useAppStore.getState().selectedBot, "bot_z", "the hold is not also a tap");
  } finally {
    t.mock.timers.reset();
    await act(async () => { useAppStore.getState().setSelectedBot(previous); });
  }
});

test("minimized, the bar is one strip without Feedback or Conversations; opening brings both back", async () => {
  await render();
  assert.ok(document.querySelector('button[aria-label="Feedback"], button[title="Conversations"]') === null);
  await toggle();
  assert.ok(document.querySelector('button[aria-label="Feedback"]'));
  assert.ok(document.querySelector('button[title="Conversations"]'));
  await toggle();
  assert.ok(document.querySelector('button[aria-label="Feedback"], button[title="Conversations"]') === null);
});

test("minimized, the strip shows running bots as faces and counts the rest", async () => {
  emptyIds.add("bot_a").add("bot_b");
  try {
    await render();
    const strip = document.querySelector<HTMLElement>('button[aria-label="Expand bot list, 2 running"]');
    assert.ok(strip);
    assert.equal(strip.querySelectorAll(".animate-aura-breathe").length, 2);
    assert.doesNotMatch(strip.textContent ?? "", /\+\d/);
  } finally {
    emptyIds.clear();
  }
});

test("on the avatar page during a call, the bar asks the call to move and keeps the ring on its bot", async () => {
  const { useAppStore } = await import("@/lib/useAppStore");
  const { useVoiceCallControls } = await import("../voiceCallControls");
  const previous = useAppStore.getState().selectedBot;
  const previouslyHidden = hidden.splice(0);
  const asked: string[] = [];
  const ring = () => [...document.querySelectorAll('[data-bot-slug] [aria-label$=", selected"]')]
    .map((el) => el.closest("[data-bot-slug]")?.getAttribute("data-bot-slug"));
  const pick = async (slug: string) => {
    const button = document.querySelector<HTMLButtonElement>(`[data-bot-slug="${slug}"] > button`);
    assert.ok(button);
    await act(async () => { button.click(); });
  };
  win.localStorage.setItem("floating-bots-expanded", "true");
  try {
    useAppStore.getState().setSelectedBot("bot_b"); // the page's address names bot_b; the call is with bot_a
    useVoiceCallControls.setState({ controls: { inCall: true, callBot: "bot_a", switchBot: (bot: string) => { asked.push(bot); } } as never });
    await render({}, false, undefined, false, "/avatar/bot_b");
    assert.deepEqual(ring(), ["bot_a"]);
    await act(async () => { useAppStore.getState().setSelectedBot("bot_a"); });
    await pick("bot_b");
    assert.deepEqual([asked, ring(), useAppStore.getState().selectedBot], [["bot_b"], ["bot_a"], "bot_a"]);
    await act(async () => { useVoiceCallControls.setState({ controls: null }); });
    await pick("bot_b");
    assert.deepEqual([asked, ring()], [["bot_b"], ["bot_b"]]);
  } finally {
    hidden.push(...previouslyHidden);
    await act(async () => {
      useVoiceCallControls.setState({ controls: null });
      useAppStore.getState().setSelectedBot(previous);
    });
  }
});
