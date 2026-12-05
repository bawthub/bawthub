import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { before, mock } from "node:test";
import React, { act, useLayoutEffect } from "react";
import { Window } from "happy-dom";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams, type NavigateFunction } from "react-router-dom";
import type { AutoLinkVars } from "./dispatchAutoLink";
import type { TaskBinding } from "./useTaskBindingParam";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const links: AutoLinkVars[] = [];
mock.module("@/app/useAppStore", { namedExports: { useAppStore: (select: (s: { selectedUser: string }) => unknown) => select({ selectedUser: "fixture-viewer" }) } });
mock.module("@/app/tasks/taskContext/useTaskConversationContext", { namedExports: { useLinkTaskTurn: () => ({ mutate: (vars: AutoLinkVars) => links.push(vars) }) } });
mock.module("@/app/tasks/api", { namedExports: { agentsApi: { getTask: async (shortId: string) => ({ shortId, title: "Fixture task" }) } } });
mock.module("@/app/tasks/link/LinkToTaskModal", { defaultExport: (props: { botId: string; initialTaskRef?: string | null }) => <output data-dialog-bot={props.botId} data-initial-task={props.initialTaskRef ?? ""} /> });
mock.module("../ImageLightbox", { defaultExport: () => null });
mock.module("../QuickSystemPromptEditor", { defaultExport: () => null });
mock.module("../PersonaSwitcher", { defaultExport: () => null });
let useTaskBindingParam: typeof import("./useTaskBindingParam").useTaskBindingParam;
let TaskBindingChip: typeof import("./TaskBindingChip").TaskBindingChip;
let useAutoLinkBoundTask: typeof import("./useAutoLinkBoundTask").useAutoLinkBoundTask;
let useChatStore: typeof import("../useChatStore").useChatStore;
let ChatDialogs: typeof import("../ChatDialogs").default;
before(async () => {
  ({ useTaskBindingParam } = await import("./useTaskBindingParam"));
  ({ TaskBindingChip } = await import("./TaskBindingChip"));
  ({ useAutoLinkBoundTask } = await import("./useAutoLinkBoundTask"));
  ({ useChatStore } = await import("../useChatStore"));
  ({ default: ChatDialogs } = await import("../ChatDialogs"));
});
const SESSION = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const noop = () => {};
type LinkTurn = React.ComponentProps<typeof ChatDialogs>["linkTurnParams"];
const bindings = new Map<string, TaskBinding>();
let navigate: NavigateFunction;
let currentUrl = "";

function Pane({ bot: configuredBot, sessionOverride, linkTurn }: { bot: string; sessionOverride?: string | null; linkTurn: LinkTurn }) {
  const route = useParams();
  const bot = configuredBot === "@route" ? route.bot! : configuredBot;
  const sessionId = sessionOverride !== undefined ? sessionOverride : bot === route.bot ? route.thread ?? null : null;
  const binding = useTaskBindingParam({ botId: bot, sessionId });
  useAutoLinkBoundTask({ selectedBot: bot, sessionId, taskRef: binding.taskRef });
  useLayoutEffect(() => { bindings.set(bot, binding); });
  return <section data-pane={bot}>
    <TaskBindingChip binding={binding} />
    <ChatDialogs lightbox={null} closeLightbox={noop} linkTurnParams={linkTurn} activeTaskBinding={binding.taskRef}
      closeLinkTurn={noop} systemPromptEditorOpen={false} setSystemPromptEditorOpen={noop}
      personaSwitcherOpen={false} setPersonaSwitcherOpen={noop} selectedBot={bot} botName={bot} isAgentBot onBotsChanged={noop} onPersonaSwitched={noop} />
  </section>;
}
function Fixture({ panes, sessionOverride, linkTurn }: { panes: string[]; sessionOverride?: string | null; linkTurn: LinkTurn }) {
  const location = useLocation();
  const nav = useNavigate();
  useLayoutEffect(() => { navigate = nav; currentUrl = location.pathname + location.search; });
  return <>{panes.map(bot => <Pane key={bot} bot={bot} sessionOverride={sessionOverride} linkTurn={linkTurn} />)}</>;
}
async function mount(url: string, panes = ["nova", "snark"], options: { sessionOverride?: string | null; linkTurn?: LinkTurn } = {}) {
  links.length = 0; bindings.clear(); useChatStore.setState({ bots: {} });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  await act(async () => root.render(<MemoryRouter initialEntries={[url]}><Routes>
    <Route path="/chat/:bot/:thread?" element={<Fixture panes={panes} sessionOverride={options.sessionOverride} linkTurn={options.linkTurn ?? null} />} />
  </Routes></MemoryRouter>));
  return { host, dispose: async () => { await act(async () => root.unmount()); host.remove(); } };
}
async function go(to: string | number) { await act(async () => { if (typeof to === "number") navigate(to); else navigate(to); }); }
function start(bot: string, trigger: string) { useChatStore.getState().setLastStreamUserMsgId(bot, trigger); }
function complete(bot: string, trigger: string, sessionId = OTHER) {
  const turnId = `turn-${trigger}`;
  useChatStore.getState().setTurnMessageMapping(bot, turnId, trigger);
  window.dispatchEvent(new window.CustomEvent("app:turn-complete", { detail: { bot_id: bot, turn_id: turnId, status: "completed", session_id: sessionId } }));
}
function chipBots(host: HTMLElement) { return [...host.querySelectorAll("[data-pane]")].filter(el => el.querySelector('[aria-label^="Chat bound to"]')).map(el => el.getAttribute("data-pane")); }

for (const panes of [["nova", "snark"], ["snark", "nova"]]) {
  test(`explicit binding follows URL pane in ${panes.join("/ ")} split; sibling clear/completion cannot claim it`, async () => {
    const ui = await mount(`/chat/nova/${SESSION}?task=task-1929&message=anchor`, panes);
    try {
      assert.deepEqual(chipBots(ui.host), ["nova"]);
      assert.equal(bindings.get("nova")?.taskRef, "TASK-1929"); assert.equal(bindings.get("snark")?.taskRef, null);
      await act(async () => bindings.get("snark")!.clear());
      assert.match(currentUrl, /task=task-1929/);
      await act(async () => { start("snark", "sibling-trigger"); complete("snark", "sibling-trigger"); });
      assert.equal(links.length, 0);
      await act(async () => ui.host.querySelector<HTMLButtonElement>('[data-pane="nova"] button[aria-label="Clear task binding"]')!.click());
      assert.equal(currentUrl, `/chat/nova/${SESSION}?message=anchor`); assert.deepEqual(chipBots(ui.host), []);
      assert.equal(links.length, 0, "clearing is not durable unlinking");
    } finally { await ui.dispose(); }
  });
}

test("matching bot but wrong displayed session cannot consume or clear explicit binding", async () => {
  const ui = await mount(`/chat/nova/${SESSION}?task=TASK-1929`, ["nova"], { sessionOverride: OTHER });
  try { assert.deepEqual(chipBots(ui.host), []); await act(async () => bindings.get("nova")!.clear()); assert.match(currentUrl, /task=TASK-1929/); }
  finally { await ui.dispose(); }
});

test("refresh, back/forward, bot and thread changes derive binding only from current route identity", async () => {
  const url = `/chat/nova/${SESSION}?task=TASK-1929`;
  let ui = await mount(url, ["snark", "nova"]);
  try { assert.deepEqual(chipBots(ui.host), ["nova"]); assert.equal(links.length, 0); } finally { await ui.dispose(); }
  ui = await mount(url, ["snark", "nova"]);
  try {
    assert.deepEqual(chipBots(ui.host), ["nova"]);
    await go(`/chat/snark/${OTHER}`); assert.deepEqual(chipBots(ui.host), []);
    await go(-1); assert.deepEqual(chipBots(ui.host), ["nova"]);
    await go(1); assert.deepEqual(chipBots(ui.host), []);
    await go(`/chat/snark/${OTHER}?task=TASK-1930`); assert.deepEqual(chipBots(ui.host), ["snark"]);
    await go(`/chat/nova/${OTHER}`); assert.deepEqual(chipBots(ui.host), []);
    assert.equal(links.length, 0, "browsing never creates an association");
  } finally { await ui.dispose(); }
});

for (const panes of [["nova", "snark"], ["snark", "nova"]]) {
  test(`dialog, chip and completion use the same URL binding with panes ${panes.join("/")}`, async () => {
    const linkTurn = { botId: "nova", sessionId: SESSION, triggerMessageId: "manual-trigger", turnId: null };
    const ui = await mount(`/chat/nova/${SESSION}?task=TASK-1929`, panes, { linkTurn });
    try {
      assert.deepEqual(chipBots(ui.host), ["nova"]);
      const dialogs = ui.host.querySelectorAll("[data-dialog-bot]"); assert.equal(dialogs.length, 1);
      assert.equal(dialogs[0].getAttribute("data-dialog-bot"), "nova"); assert.equal(dialogs[0].getAttribute("data-initial-task"), "TASK-1929");
      await act(async () => { start("nova", "bound-trigger"); complete("nova", "bound-trigger"); });
      assert.equal(links.length, 1); assert.equal(links[0].taskRef, "TASK-1929"); assert.equal(links[0].botId, "nova");
    } finally { await ui.dispose(); }
  });
}

test("sibling dialog has no foreign task suggestion; explicit manual suggestion is preserved", async () => {
  for (const initialTaskRef of [undefined, "TASK-77"]) {
    const ui = await mount(`/chat/nova/${SESSION}?task=TASK-1929`, ["nova", "snark"], {
      linkTurn: { botId: "snark", sessionId: OTHER, triggerMessageId: "manual-trigger", turnId: null, initialTaskRef },
    });
    try { const dialogs = ui.host.querySelectorAll("[data-dialog-bot]"); assert.equal(dialogs.length, 1); assert.equal(dialogs[0].getAttribute("data-dialog-bot"), "snark"); assert.equal(dialogs[0].getAttribute("data-initial-task"), initialTaskRef ?? ""); }
    finally { await ui.dispose(); }
  }
});

test("send snapshot survives clear and bot/thread navigation; admitted/queued event destination wins exactly once", async () => {
  const ui = await mount(`/chat/nova/${SESSION}?task=TASK-1929`);
  try {
    await act(async () => start("nova", "accepted-trigger"));
    await act(async () => bindings.get("nova")!.clear());
    await act(async () => start("nova", "unbound-trigger"));
    await go(`/chat/snark/${OTHER}?task=TASK-1930`);
    await act(async () => { complete("nova", "accepted-trigger"); complete("nova", "accepted-trigger"); complete("nova", "unbound-trigger"); });
    assert.equal(links.length, 1); assert.deepEqual(links[0], {
      taskRef: "TASK-1929", botId: "nova", sessionId: OTHER, triggerMessageId: "accepted-trigger", turnId: "turn-accepted-trigger", source: "CHAT",
    });
  } finally { await ui.dispose(); }
});

test("plain history never infers send intent, even when a completed turn has a canonical session", async () => {
  const ui = await mount(`/chat/nova/${SESSION}`);
  try { assert.deepEqual(chipBots(ui.host), []); await act(async () => { start("nova", "history-trigger"); complete("nova", "history-trigger"); }); assert.equal(links.length, 0); }
  finally { await ui.dispose(); }
});

test("switching the routed pane to an already-running bot cannot retroactively snapshot that turn", async () => {
  const ui = await mount(`/chat/nova/${SESSION}`, ["@route"]);
  try {
    await act(async () => start("snark", "already-running"));
    await go(`/chat/snark/${OTHER}?task=TASK-1930`);
    await act(async () => complete("snark", "already-running"));
    assert.equal(links.length, 0, "the send occurred before this pane had a binding");
    await act(async () => { start("snark", "new-bound-turn"); complete("snark", "new-bound-turn"); });
    assert.equal(links.length, 1); assert.equal(links[0].triggerMessageId, "new-bound-turn");
  } finally { await ui.dispose(); }
});

test("unanchored and malformed explicit bindings cannot auto-link", async () => {
  for (const url of [`/chat/nova?task=TASK-1929`, `/chat/nova/${SESSION}?task=not-a-task`, `/chat/nova/not-a-session?task=TASK-1929`]) {
    const ui = await mount(url);
    try { await act(async () => { start("nova", "ineligible"); complete("nova", "ineligible"); }); assert.equal(links.length, 0); }
    finally { await ui.dispose(); }
  }
});

test("ChatUIBody feeds one scoped value to chip, dialog and autolink, independent of primary pane", () => {
  const source = readFileSync(new URL("../ChatUIBody.tsx", import.meta.url), "utf8");
  assert.match(source, /const \{ selectedThread, [^}]*\} = useChatPaneNavigation\(\{\s*botId: selectedBot, routeBot, userId: selectedUser,?\s*\}\)/);
  const paneNavigation = readFileSync(new URL("../history/usePaneAnchor.ts", import.meta.url), "utf8");
  assert.match(paneNavigation, /const selectedThread = isUrlPane \? routeThread : null/);
  assert.match(source, /useTaskBindingParam\(\{ botId: selectedBot, sessionId: selectedThread \}\)/);
  assert.match(source, /const activeTaskBinding = taskBinding.taskRef/);
  assert.match(source, /useAutoLinkBoundTask\(\{ selectedBot, sessionId: selectedThread, taskRef: activeTaskBinding \}\)/);
  assert.match(source, /activeTaskBinding=\{activeTaskBinding\}/); assert.match(source, /<TaskBindingChip binding=\{taskBinding\}/);
});
