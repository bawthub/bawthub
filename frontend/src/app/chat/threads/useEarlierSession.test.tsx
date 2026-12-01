import assert from "node:assert/strict";
import { after, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { EarlierSessionStrip } from "../EarlierSessionStrip";
import { SessionResumptionBoundary } from "../SessionResumptionBoundary";
import { ChatPaneBotContext } from "../chatPaneBot";
import { useChatStore, type Message } from "../useChatStore";
import { setCurrentDisplayedThread } from "./currentDisplayedThread";
import { handleSessionResumed } from "./sessionResumptionEvents";
import { useEarlierSession, earlierSessionContext, earlierSessionView, advanceEarlierSessionView } from "./useEarlierSession";
import { useSelectedThread } from "./useSelectedThread";
import { threadScopeKey, useThreadStore, type ThreadMeta } from "./useThreadStore";

const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.happyDOM.abort());

const A = "00000000-0000-4000-8000-000000002063";
const B = "00000000-0000-4000-8000-000000002064";
const C = "00000000-0000-4000-8000-000000002065";
const bot = "earlier-session-fixture";
const user = "viewer";
const url = (id?: string) => `/chat/${bot}${id ? `/${id}` : ""}`;
const receipt = { turnId: "accepted", sessionId: A, previousSessionId: C, acceptedAt: 1793916000,
  sessionStartedAt: 1793000000, title: "Earlier investigation" };
const prompt = { id: "prompt", role: "user", content: "Continue", sessionResumption: receipt } as Message;
const thread = (id: string, active = false): ThreadMeta => ({
  id, botId: bot, title: id === A ? "A deliberately long earlier investigation title without data truncation ".repeat(6) : `Conversation ${id}`,
  titleSource: "user", firstMessageText: null, initiatedBy: null, status: active ? "active" : "archived", startedAt: "2026-10-26T07:33:20Z",
  endedAt: null, archivedAt: null, firstMessageAt: null, lastActivityAt: "2026-11-05T10:00:00Z",
  messageCount: 1, turnCount: 1, firstUserMessage: null, lastUserMessage: null, summary: null, model: null, forkedFrom: null,
});
const threads = [thread(B, true), thread(A), thread(C)];

test("continuous and explicit latest sessions never show a false earlier indicator", () => {
  assert.equal(earlierSessionContext(earlierSessionView("scope", null), threads, [prompt]), null);
  assert.equal(earlierSessionContext(earlierSessionView("scope", B), threads, [prompt]), null);
});

test("browse origin beats stale history; a new accepted receipt beats the browse origin", () => {
  const initial = earlierSessionView("scope", B);
  const browse = advanceEarlierSessionView(initial, "scope", A);
  assert.equal(earlierSessionContext(browse, threads, [prompt])?.backSessionId, B);
  assert.equal(earlierSessionContext({ ...browse, receipt }, threads, [prompt])?.backSessionId, C);
  assert.equal(earlierSessionContext({ ...browse, dismissed: true, receipt }, threads, [prompt]), null);
  const continuousBrowse = advanceEarlierSessionView(earlierSessionView("scope", null), "scope", A);
  assert.equal(earlierSessionContext(continuousBrowse, threads, [prompt])?.backSessionId, null);
  assert.equal(earlierSessionContext({ ...continuousBrowse, receipt }, threads, [prompt])?.backSessionId, C);
});

test("refresh recovers accepted target, but fresh bot/user scopes cannot inherit navigation or dismissal", () => {
  const direct = earlierSessionView("bot::person", A);
  assert.equal(earlierSessionContext(direct, threads, [prompt])?.backSessionId, C);
  const other = advanceEarlierSessionView({ ...direct, dismissed: true }, "other::person", C);
  assert.equal(other.dismissed, false);
  assert.equal(other.previousSessionId, null);
  assert.equal(other.receipt, null);
});

async function mount(initial = url(), initialMessages: Message[] = [], listedThreads = threads) {
  const { createRoot } = await import("react-dom/client");
  useChatStore.setState({ bots: {} });
  useChatStore.getState().setMessages(bot, initialMessages);
  const originalHydrate = useThreadStore.getState().hydrateThreads;
  // Metadata is seeded locally; navigation must not require any write request.
  useThreadStore.setState({
    threadsByBot: { [threadScopeKey(bot, user)]: listedThreads },
    hydrateThreads: async () => {},
  });
  let go!: ReturnType<typeof useNavigate>;
  let path = "";
  let viewer = user;
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  function Pane() {
    const params = useParams();
    const selectedBot = params.bot!;
    const sessionId = useSelectedThread();
    go = useNavigate();
    path = useLocation().pathname;
    const messages = useChatStore(state => state.getBotState(selectedBot).messages);
    const state = useEarlierSession({ botId: selectedBot, userId: viewer, sessionId, messages });
    return <ChatPaneBotContext.Provider value={selectedBot}>
      <div className="composer-glass-panel">
        <EarlierSessionStrip botId={selectedBot} context={state.context} onDismiss={state.dismiss} />
        <textarea aria-label="Message" />
      </div>
      {messages.map(message => <SessionResumptionBoundary key={message.id} message={message} />)}
    </ChatPaneBotContext.Provider>;
  }
  const render = () => <MemoryRouter initialEntries={[initial]}><Routes>
    <Route path="/chat/:bot/:thread?" element={<Pane />} />
  </Routes></MemoryRouter>;
  await act(async () => root.render(render()));
  const renderAgain = () => root.render(render());
  return {
    host,
    get path() { return path; },
    strip: () => host.querySelector("[data-earlier-session]"),
    back: () => host.querySelector<HTMLAnchorElement>("[data-earlier-session] a"),
    async navigate(target: string) { await act(async () => go(target)); },
    async messages(messages: Message[]) { await act(async () => useChatStore.getState().setMessages(bot, messages)); },
    async changeUser(next: string) { viewer = next; await act(async () => renderAgain()); },
    async dispose() {
      await act(async () => root.unmount());
      host.remove(); useThreadStore.setState({ hydrateThreads: originalHydrate });
      setCurrentDisplayedThread(bot, null);
    },
  };
}

test("mounted browsing strip preserves continuous origin; Back is URL-only and explicit latest hides it", async t => {
  const writes: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") writes.push(init.method);
    throw new Error("No backend calls should be needed");
  });
  const ui = await mount();
  try {
    assert.ok(ui.strip() === null);
    await ui.navigate(url(A));
    assert.ok(ui.strip());
    assert.equal(ui.back()?.getAttribute("href"), url());
    assert.match(ui.strip()!.textContent!, /A deliberately long earlier investigation/);
    assert.match(ui.strip()!.textContent!, /2026/);
    assert.equal(ui.strip()!.nextElementSibling?.tagName, "TEXTAREA");
    await act(async () => ui.back()!.click());
    assert.equal(ui.path, url());
    assert.ok(ui.strip() === null);
    await ui.navigate(url(B));
    assert.ok(ui.strip() === null);
    assert.deepEqual(writes, []);
  } finally { await ui.dispose(); }
});

test("mounted archived-to-archived browse keeps origin until actual HTTP/SSE acceptance overrides it", async () => {
  const ui = await mount(url(C));
  try {
    await ui.navigate(url(A));
    await ui.messages([prompt]); // History hydration is not live acceptance.
    assert.equal(ui.back()?.getAttribute("href"), url(C));
    setCurrentDisplayedThread(bot, A);
    const event = { _type: "session_resumed", bot_id: bot, user_id: user, session_id: A, turn_id: "live-accepted",
      trigger_message_id: prompt.id, session_resumption: { turn_id: "live-accepted", session_id: A,
        previous_session_id: B, accepted_at: receipt.acceptedAt + 1, session_started_at: receipt.sessionStartedAt, title: receipt.title } };
    await act(async () => { assert.equal(handleSessionResumed(event), true); });
    assert.equal(ui.back()?.getAttribute("href"), url(B));
    // Existing inline marker shares the same server-owned Back target.
    const inline = ui.host.querySelector<HTMLAnchorElement>("[data-session-resumption] a");
    assert.equal(inline?.getAttribute("href"), url(B));
    await act(async () => inline!.click());
    assert.equal(ui.path, url(B));
    assert.ok(ui.strip() === null);
  } finally { await ui.dispose(); }
});

test("dismissal survives messages, receipt replay and stream completion, and resets on leaving the view", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  const ui = await mount();
  try {
    await ui.navigate(url(A));
    await act(async () => ui.host.querySelector<HTMLButtonElement>('[aria-label="Dismiss earlier session indicator"]')!.click());
    assert.ok(ui.strip() === null);
    await ui.messages([prompt, { id: "answer", role: "assistant", content: "done" } as Message]);
    setCurrentDisplayedThread(bot, A);
    await act(async () => { handleSessionResumed({ _type: "session_resumed", bot_id: bot, user_id: user,
      session_id: A, turn_id: receipt.turnId, trigger_message_id: prompt.id, session_resumption: {
        turn_id: receipt.turnId, session_id: A, previous_session_id: C,
        accepted_at: receipt.acceptedAt, title: receipt.title, session_started_at: receipt.sessionStartedAt,
      } }); });
    assert.ok(ui.strip() === null);
    await ui.navigate(url(C));
    await ui.navigate(url(A));
    assert.ok(ui.strip());
    assert.equal(ui.back()?.getAttribute("href"), url(C));
    await ui.changeUser("another-viewer");
    assert.equal(ui.strip() === null, true, "no origin or metadata may leak to a different user");
  } finally { await ui.dispose(); }
});

test("a deep-linked session outside the bounded switcher list uses scoped metadata without writing", async t => {
  const reads: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(!init?.method || init.method === "GET");
    reads.push(String(input));
    return Response.json({ id: A, bot_id: bot, status: "archived",
      started_at: "2026-10-26T07:33:20Z", ended_at: null, archived_at: null,
      session_metadata: { title: "A session older than the first200 rows" } });
  });
  const ui = await mount(url(A), [], [thread(B, true)]);
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    assert.equal(ui.back()?.getAttribute("href"), url());
    assert.match(ui.strip()!.textContent!, /older than the first200/);
    assert.equal(reads.length, 1);
    assert.match(reads[0], /bot_id=earlier-session-fixture&user=viewer/);
  } finally { await ui.dispose(); }
});

test("direct history reload recovers receipt Back and inline link uses pane bot, not global selection", async () => {
  const ui = await mount(url(A), [prompt]);
  try {
    assert.equal(ui.back()?.getAttribute("href"), url(C));
    assert.equal(ui.host.querySelector("[data-session-resumption] a")?.getAttribute("href"), url(C));
    await ui.navigate("/chat/another-bot");
    assert.ok(ui.strip() === null);
  } finally { await ui.dispose(); }
});
