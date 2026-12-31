import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useLayoutEffect, useRef } from "react";
import { Window } from "happy-dom";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatStreamProvider, useChatStream } from "./ChatStreamContext";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { useChatSenders } from "./useChatSenders";
import type { UseSendMessageArgs } from "./useSendMessage";
import { useChatHistory, type ChatHistoryApi } from "../history/useChatHistory";
import { useChatStore, type MessageAttachment } from "../useChatStore";
import { projectInterruptTimeline } from "../interruptTimeline";
import { assistantFollowUpUserIds } from "../assistantFollowUps";
import { useSelectedThread } from "../threads/useSelectedThread";
import { __resetCurrentDisplayedThreadForTests, setCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { useQueuedSteers } from "../turns/queuedSteers";
import { chatBoxKey, getChatDraft, useChatUiStore } from "../useChatUiStore";
import { emitAppEvent } from "@/lib/appEvents";

// Offline, mounted hook integration: no mocked send, resolver, serialization,
// resumption or lifecycle handlers. This does not reproduce an idle-time cause
// or exercise the backend's persistence/bridge session switching.
const window = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  requestAnimationFrame: { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
  cancelAnimationFrame: { configurable: true, value: (id: ReturnType<typeof setTimeout>) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const A = "00000000-0000-4000-8000-000000001918";
const B = "00000000-0000-4000-8000-000000001919";
const bot = "session-continuity-owner";
const sibling = "session-continuity-sibling";
const viewer = "fixture-viewer";
const archivedUrl = `/chat/${bot}/${A}`;
const boxA = chatBoxKey(bot, A);
const noop = () => {};
const flush = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)); }); };
type Body = { botId: string; user: string; session_id?: string; user_message_id: string; assistant_message_id: string; messages: { role: string; content: string }[] };
type SteerBody = { botId: string; userId: string; sessionId?: string; turnId: string; messageId: string; message: string };
type Row = { id: string; role: string; content: string; timestamp: number; session_resumption?: Record<string, unknown> };
type Running = { id: string; trigger_message_id: string; session_id?: string; status: string; steer_caps: string[] };
type Sender = ReturnType<typeof useChatSenders>;

function fakeServer(t: TestContext, runningSession?: string | null) {
  const chats: Body[] = [];
  const steers: SteerBody[] = [];
  const reads: URL[] = [];
  const unexpected: string[] = [];
  const pipes: ReadableStreamDefaultController<Uint8Array>[] = [];
  const history = new Map<string, Row[]>();
  // B is the preexisting durable active conversation, independent of whether
  // a bot turn is executing. Idle fixtures return an empty active turn list.
  const activeSession = B;
  let lastAcceptedSession = B;
  let running: Running | null = runningSession === undefined ? null : {
    id: "original-running-turn", trigger_message_id: "original-B-trigger",
    ...(runningSession ? { session_id: runningSession } : {}),
    status: "running", steer_caps: ["next"],
  };
  let ack: Record<string, unknown> = { ok: true, session_id: A, persisted: true };
  let ackStatus = 200;
  let chatRefusal: { status: number; detail: string } | undefined;
  let lookupStatus = 200;
  let onLookup = noop;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = init?.method ?? "GET";
    if (method === "GET" && url.pathname === "/api/chat/turn-logs") {
      if (!url.searchParams.has("bot_id")) {
        reads.push(url); return Response.json({ turns: running ? [{ ...running, bot_id: bot }] : [] });
      }
      onLookup();
      reads.push(url);
      assert.ok([bot, sibling].includes(url.searchParams.get("bot_id")!));
      if (lookupStatus !== 200) return Response.json({ detail: "lookup failed" }, { status: lookupStatus });
      return Response.json({ turns: url.searchParams.get("bot_id") === bot && running ? [running] : [] });
    }
    if (method === "GET" && url.pathname === "/api/chat/turn-logs/original-running-turn/response") {
      reads.push(url); return Response.json({ status: "running", response_text: null });
    }
    if (method === "GET" && url.pathname === "/api/chat/history/around") {
      // Resync adopts a running turn whose trigger isn't loaded by fetching it.
      reads.push(url); return Response.json({ messages: [], has_more: false });
    }
    if (method === "GET" && url.pathname === "/api/chat/history") {
      reads.push(url);
      assert.equal(url.searchParams.get("user_id"), viewer);
      return Response.json({ messages: history.get(`${url.searchParams.get("botId")}:${url.searchParams.get("session_id") ?? "continuous"}`) ?? [], has_more: false });
    }
    if (method === "GET" && url.pathname === "/api/chat/proxy/v1/inter-bot-deliveries") {
      assert.ok([bot, sibling].includes(url.searchParams.get("target_bot_id")!));
      assert.equal(url.searchParams.get("status"), "QUEUED");
      reads.push(url); return Response.json({ deliveries: [] });
    }
    // TASK-2126: hydration settles a missing starting marker from its delivery's
    // own status; DISPATCHING leaves the marker to the fixture's lifecycle events.
    if (method === "GET" && url.pathname.startsWith("/api/chat/proxy/v1/inter-bot-deliveries/")) {
      return Response.json({ status: "DISPATCHING" });
    }
    if (method === "POST" && url.pathname === "/api/chat") {
      const body = JSON.parse(String(init?.body)) as Body;
      assert.equal(body.user, viewer); assert.ok([bot, sibling].includes(body.botId));
      assert.ok(body.user_message_id); assert.ok(body.assistant_message_id);
      chats.push(body);
      if (chatRefusal) return new Response(`LLM Error: ${JSON.stringify({ detail: chatRefusal.detail })}`, { status: chatRefusal.status });
      return new Response(new ReadableStream<Uint8Array>({ start(controller) { pipes.push(controller); } }), {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    if (method === "POST" && url.pathname === "/api/chat/steer") {
      steers.push(JSON.parse(String(init?.body)) as SteerBody);
      return Response.json(ack, { status: ackStatus });
    }
    unexpected.push(`${method} ${url.pathname}${url.search}`);
    throw new Error(`Unmocked request forbidden: ${unexpected.at(-1)}`);
  });
  const emit = (index: number, event: unknown) => pipes[index].enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
  return {
    chats, steers, reads, unexpected, history, emit,
    get activeSession() { return activeSession; },
    setAck(value: Record<string, unknown>, status = 200) { ack = value; ackStatus = status; },
    refuseChat(status: number, detail: string) { chatRefusal = { status, detail }; },
    failLookup() { lookupStatus = 500; },
    beforeLookup(callback: () => void) { onLookup = callback; },
    queued(index: number) {
      const body = chats[index];
      emit(index, { object: "chat.completion.queued", turn_id: `queued-${index}`, delivery_id: `delivery-${index}`,
        user_message_id: body.user_message_id, assistant_message_id: body.assistant_message_id, status: "QUEUED" });
    },
    async finish(index: number, resume = false) {
      const body = chats[index];
      const session = body.session_id ?? activeSession;
      const turn = `admitted-${index}`;
      const receipt = { turn_id: turn, session_id: session, previous_session_id: lastAcceptedSession,
        accepted_at: 1790000100, session_started_at: 1780000000, title: session === A ? "Archived A" : "Current B" };
      await act(async () => {
        dispatchUnifiedEvent(JSON.stringify({ _type: "turn_start", bot_id: body.botId, user_id: viewer,
          session_id: session, turn_id: turn, trigger_message_id: body.user_message_id,
          assistant_message_id: body.assistant_message_id, role: "user", content: body.messages[0].content, ts: 1790000100 }));
        if (resume) emit(index, { object: "chat.completion.session_resumed", bot_id: body.botId, session_id: session,
          turn_id: turn, trigger_message_id: body.user_message_id, session_resumption: receipt });
        emit(index, { choices: [{ delta: { content: "fixture answer" } }] });
      });
      await flush();
      if (resume) assert.equal(useChatStore.getState().getBotState(body.botId).messages.find(m => m.id === body.user_message_id)?.sessionResumption?.sessionId, session,
        "the real HTTP SSE parser must apply this accepted transition receipt");
      lastAcceptedSession = session;
      const persistedRows = [
        { id: body.user_message_id, role: "user", content: body.messages[0].content, timestamp: 1790000100,
          ...(resume ? { session_resumption: receipt } : {}) },
        { id: body.assistant_message_id, role: "assistant", content: "fixture answer", timestamp: 1790000101 },
      ];
      history.set(`${body.botId}:${session}`, persistedRows);
      const continuousKey = `${body.botId}:continuous`;
      history.set(continuousKey, [...(history.get(continuousKey) ?? []), ...persistedRows]);
      await act(async () => dispatchUnifiedEvent(JSON.stringify({ _type: "turn_complete", bot_id: body.botId,
        user_id: viewer, session_id: session, turn_id: turn, assistant_message_id: body.assistant_message_id,
        status: "completed", response_text: "fixture answer", ts: 1790000101 })));
      running = null;
      await flush();
      assert.ok(useChatStore.getState().turnCompletions[`${body.botId}:${turn}`]);
    },
  };
}

let rosterAgent = true;
async function mount(panes = [bot], url = archivedUrl, roster?: { slug: string; bot_type: string }[]) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (roster) client.setQueryData(["bots"], roster);
  const apis = new Map<string, { sender: Sender; history: ChatHistoryApi; stream: ReturnType<typeof useChatStream> }>();
  let path = "";
  function Pane({ selectedBot }: { selectedBot: string }) {
    const params = useParams();
    const thread = useSelectedThread();
    // Same route ownership rule as ChatUIBody: not a primary/left-pane rule.
    const sessionId = params.bot === selectedBot ? thread : null;
    const stream = useChatStream();
    const streamRef = useRef(stream); streamRef.current = stream;
    const sync = useRef({});
    const suppressed = useRef(true);
    const isAgent = useRef(true);
    useLayoutEffect(() => {
      setCurrentDisplayedThread(selectedBot, sessionId);
      return () => setCurrentDisplayedThread(selectedBot, null);
    }, [selectedBot, sessionId]);
    const sender = useChatSenders({ selectedBot, selectedUser: viewer, sessionId, isAgentBot: rosterAgent,
      steerCapabilities: ["next"], injectUserPrefix: false, ttsMode: false, isTouchDevice: true,
      imageAttach: { hasImages: false, images: [] } as unknown as UseSendMessageArgs["imageAttach"],
      chatStream: stream, setInputValue: value => useChatUiStore.getState().setDraft(chatBoxKey(selectedBot, sessionId), value), setIsLoading: noop,
      side: { sessionId: null, imageAttach: { hasImages: false, images: [] } as unknown as UseSendMessageArgs["imageAttach"], setInputValue: noop } });
    const history = useChatHistory({ selectedBot, selectedUser: viewer, sessionId, anchorMessageId: null,
      anyBotStreamActive: stream.getStreamsForBot(selectedBot).some(s => s.status === "streaming"),
      fetchToolActivity: async () => {}, suppressResumeRef: suppressed, isAgentBotRef: isAgent,
      chatStreamRef: streamRef, lastBackgroundSyncRef: sync,
      setPendingActivityByMessageId: noop, setIsLoading: noop,
      scrollContainerRef: { current: null }, unlockAndFollow: noop, followBottom: noop, lockScroll: noop,
      updateScrollGeometry: noop, setScrollSuspended: noop });
    useLayoutEffect(() => { apis.set(selectedBot, { sender, history, stream }); });
    return <section data-pane={selectedBot} data-session={sessionId ?? "continuous"} />;
  }
  function Fixture() {
    const location = useLocation();
    useLayoutEffect(() => { path = location.pathname + location.search; });
    return <>{panes.map(id => <Pane key={id} selectedBot={id} />)}</>;
  }
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[url]}>
    <VoiceCallProvider><ChatStreamProvider><Routes><Route path="/chat/:bot/:thread?" element={<Fixture />} /></Routes></ChatStreamProvider></VoiceCallProvider>
  </MemoryRouter></QueryClientProvider>));
  await flush();
  return { apis, host, get path() { return path; }, async dispose() { await act(async () => root.unmount()); client.clear(); host.remove(); } };
}
function reset() {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {}, liveChangedFilesByBot: {}, pendingQuestionsByBot: {}, pendingApprovalsByBot: {} });
  __resetCurrentDisplayedThreadForTests();
  useQueuedSteers.setState({ messages: {} });
  useChatUiStore.setState({ byBot: {} });
}
async function send(ui: Awaited<ReturnType<typeof mount>>, text: string, selectedBot = bot, continuous = false) {
  await act(async () => { await (continuous ? ui.apis.get(selectedBot)!.sender.sendContinuous : ui.apis.get(selectedBot)!.sender.send)(text); });
  await flush();
}

for (const panes of [[bot, sibling], [sibling, bot]]) for (const remount of [false, true]) {
  test(`archived A survives two ordinary HTTP sends after resumption/terminal/history (${panes.join("/")}; ${remount ? "remounted" : "same mounted pane"})`, async t => {
    reset(); const server = fakeServer(t);
    let ui = await mount(panes);
    try {
      assert.equal(server.activeSession, B);
      await send(ui, "first ordinary continuation");
      assert.equal(server.chats.length, 1); assert.equal(server.steers.length, 0);
      assert.equal(server.chats[0].session_id, A);
      assert.equal(ui.path, archivedUrl);
      await server.finish(0, true);
      assert.equal(ui.apis.get(bot)!.stream.getStreamsForBot(bot).length, 0, "terminal retires the real provider transport");
      await act(async () => ui.apis.get(bot)!.history.loadRecentHistory(true));
      assert.equal(useChatStore.getState().getBotState(bot).messages.find(m => m.id === server.chats[0].user_message_id)?.sessionResumption?.previousSessionId, B);
      if (remount) { await ui.dispose(); reset(); ui = await mount(panes); }
      assert.equal(ui.path, archivedUrl);
      assert.equal(useChatStore.getState().getBotState(bot).messages.find(m => m.id === server.chats[0].user_message_id)?.sessionResumption?.sessionId, A,
        "receipt is recovered from fake canonical history, including after local state is discarded");
      await send(ui, "second ordinary continuation");
      assert.deepEqual(server.chats.map(body => body.session_id), [A, A]);
      await server.finish(1);
      assert.equal(ui.path, archivedUrl);
      await send(ui, "sibling ordinary send", sibling);
      assert.equal(server.chats[2].botId, sibling);
      assert.equal(Object.hasOwn(server.chats[2], "session_id"), false, "sibling must not inherit the URL owner's A");
      await act(async () => server.queued(2)); await flush();
      assert.equal(server.steers.length, 0);
      assert.ok(server.reads.filter(url => url.pathname === "/api/chat/turn-logs" && url.searchParams.get("limit") === "10").length >= 3);
      assert.ok(server.reads.filter(url => url.pathname === "/api/chat/history" && url.searchParams.get("botId") === bot).every(url => url.searchParams.get("session_id") === A));
      assert.deepEqual(server.unexpected, []);
    } finally { await ui.dispose(); }
  });
}

for (const continuous of [false, true]) {
  test(`${continuous ? "deliberate sendContinuous" : "/new"} omits archived A from actual HTTP body`, async t => {
    reset(); const server = fakeServer(t); const ui = await mount();
    try {
      await send(ui, continuous ? "continuous on purpose" : "/new", bot, continuous);
      assert.equal(server.chats.length, 1); assert.equal(server.steers.length, 0);
      assert.equal(Object.hasOwn(server.chats[0], "session_id"), false);
      await act(async () => server.queued(0)); await flush();
      assert.equal(ui.path, archivedUrl, "a queued /new has not yet earned navigation");
      assert.deepEqual(server.unexpected, []);
    } finally {
      // A queued reset owns its submit lock beyond pane unmount. Terminate the
      // fake delivery so this fixture cannot lock the next test's same bot.
      await act(async () => emitAppEvent("app:ordinary-delivery-terminal", {
        bot_id: bot, user_id: viewer, user_message_id: server.chats[0]?.user_message_id, status: "CANCELLED",
      } as never));
      await ui.dispose();
    }
  });
}

test("busy B with displayed A queues one ordinary explicit-A HTTP request without stealing B routing", async t => {
  reset(); const server = fakeServer(t, B); const ui = await mount();
  try {
    await act(async () => {
      const store = useChatStore.getState();
      store.addActiveTurn(bot, "original-running-turn");
      store.setTurnMessageMapping(bot, "original-running-turn", "original-B-trigger");
      store.setActiveStreamMessageId(bot, "original-B-trigger"); store.setLastStreamUserMsgId(bot, "original-B-trigger");
    });
    const pointers = () => { const state = useChatStore.getState().getBotState(bot); return [state.activeStreamMessageId, state.lastStreamUserMsgId, state.turnToMessageId["original-running-turn"]]; };
    await send(ui, "continue A, do not interrupt B");
    assert.equal(server.steers.length, 0); assert.equal(server.chats.length, 1);
    assert.equal(server.chats[0].session_id, A);
    assert.deepEqual(pointers(), ["original-B-trigger", "original-B-trigger", "original-B-trigger"], "HTTP admission pending cannot steal live B pointers");
    await act(async () => server.queued(0)); await flush();
    assert.deepEqual(pointers(), ["original-B-trigger", "original-B-trigger", "original-B-trigger"]);
    assert.deepEqual(useChatStore.getState().activeTurnsByBot[bot], ["original-running-turn"]);
    assert.equal(ui.path, archivedUrl); assert.deepEqual(server.unexpected, []);
  } finally { await ui.dispose(); }
});

for (const ackSession of [A, undefined, B]) {
  test(`busy A steers explicit A; acknowledgement ${ackSession ?? "missing"} never creates duplicate ordinary fallback`, async t => {
    reset(); const server = fakeServer(t, A);
    server.setAck({ ok: true, persisted: true, ...(ackSession ? { session_id: ackSession } : {}) });
    const ui = await mount();
    try {
      await send(ui, "same conversation steer");
      assert.equal(server.steers.length, 1); assert.equal(server.chats.length, 0);
      const request = server.steers[0];
      assert.equal(request.sessionId, A); assert.equal(request.turnId, "original-running-turn");
      assert.equal(request.botId, bot); assert.equal(request.userId, viewer);
      const rows = useChatStore.getState().getBotState(bot).messages;
      if (ackSession === A) {
        assert.ok(!rows.some(row => row.id?.startsWith("error-steer-")));
        assert.equal(useQueuedSteers.getState().messages[request.messageId]?.state, "queued");
      } else {
        assert.ok(rows.some(row => row.content.includes("delivery is unconfirmed")), "missing/different canonical ack must not be treated as success");
        assert.equal(useQueuedSteers.getState().messages[request.messageId]?.state, "uncertain");
      }
      assert.equal(ui.path, archivedUrl); assert.deepEqual(server.unexpected, []);
    } finally { await ui.dispose(); }
  });
}

test("accepted B to archived A to default B receipts survive continuous history and remount", async t => {
  reset(); const server = fakeServer(t);
  let ui = await mount([bot], `/chat/${bot}`);
  try {
    await send(ui, "first current B"); await server.finish(0);
    assert.equal(server.activeSession, B);
    await ui.dispose(); ui = await mount([bot]);
    assert.equal(useChatStore.getState().getBotState(bot).messages.some(m => m.sessionResumption), false,
      "navigation alone must not create a boundary");
    await send(ui, "resume archived A"); await server.finish(1, true);
    assert.equal(server.activeSession, B, "request-local historical binding must not change the default");
    await ui.dispose(); ui = await mount([bot], `/chat/${bot}`);
    await send(ui, "return to existing current B"); await server.finish(2, true);
    assert.deepEqual(server.chats.map(body => body.session_id), [undefined, A, undefined]);
    const boundaryTargets = () => useChatStore.getState().getBotState(bot).messages
      .filter(m => m.sessionResumption).map(m => [m.id, m.sessionResumption!.sessionId]);
    const expected = [[server.chats[1].user_message_id, A], [server.chats[2].user_message_id, B]];
    assert.deepEqual(boundaryTargets(), expected);
    await act(async () => ui.apis.get(bot)!.history.loadRecentHistory(true));
    assert.deepEqual(boundaryTargets(), expected);
    await ui.dispose(); reset(); ui = await mount([bot], `/chat/${bot}`);
    assert.deepEqual(boundaryTargets(), expected, "both canonical receipts recover once after local state is discarded");
    assert.deepEqual(server.unexpected, []);
  } finally { await ui.dispose(); }
});

for (const uncertain of [false, true]) {
  test(`composer ${uncertain ? "uncertain ACK keeps draft consumed" : "definite lookup refusal restores draft"}`, async t => {
    reset(); const server = fakeServer(t, A);
    if (uncertain) server.setAck({ ok: true });
    else server.failLookup();
    const ui = await mount();
    try {
      useChatUiStore.getState().setDraft(boxA, "original unsent composer text");
      await act(async () => { await ui.apis.get(bot)!.sender.send(); });
      await flush();
      assert.equal(server.chats.length, 0);
      assert.equal(server.steers.length, uncertain ? 1 : 0);
      assert.equal(getChatDraft(boxA), uncertain ? "" : "original unsent composer text");
      assert.deepEqual(server.unexpected, []);
    } finally { await ui.dispose(); }
  });
}

test("definite refusal preserves a newer draft and retains the older unsent text", async t => {
  reset(); const server = fakeServer(t, A); server.failLookup(); const ui = await mount();
  try {
    useChatUiStore.getState().setDraft(boxA, "older text submitted");
    server.beforeLookup(() => useChatUiStore.getState().setDraft(boxA, "newer draft typed during lookup"));
    await act(async () => { await ui.apis.get(bot)!.sender.send(); });
    await flush();
    assert.equal(getChatDraft(boxA), "newer draft typed during lookup");
    assert.ok(useChatStore.getState().getBotState(bot).messages.some(m => m.content.includes("Not sent:\nolder text submitted")));
    assert.equal(server.chats.length, 0); assert.equal(server.steers.length, 0);
  } finally { await ui.dispose(); }
});

for (const refusal of ["unbound lookup", "pre-acceptance 409"] as const) {
  test(`TASK-2574: ${refusal} admits exactly one selected-thread send under the original UUID`, async t => {
    reset(); const server = fakeServer(t, refusal === "unbound lookup" ? null : A);
    if (refusal === "pre-acceptance 409") server.setAck({ detail: "session_unavailable" }, 409);
    const ui = await mount();
    const text = "wait in the selected thread";
    const currentMessages = () => useChatStore.getState().getBotState(bot).messages;
    let originalId: string | undefined;
    try {
      server.beforeLookup(() => { originalId = currentMessages().find(m => m.content === text)?.id; });
      await send(ui, text);
      assert.ok(originalId);
      assert.equal(server.steers.length, refusal === "unbound lookup" ? 0 : 1);
      if (server.steers.length) assert.equal(server.steers[0].messageId, originalId);
      assert.deepEqual(server.chats.map(({ session_id, user_message_id }) => [session_id, user_message_id]), [[A, originalId]]);
      await act(async () => server.queued(0)); await flush();
      const [row, ...duplicates] = currentMessages().filter(m => m.content === text);
      assert.equal(row.id, originalId);
      assert.equal(row.interruptSourceMessageId, undefined);
      assert.equal(duplicates.length, 0);
      assert.ok(!currentMessages().some(m => m.id?.startsWith("error-")));
      assert.equal(useQueuedSteers.getState().messages[originalId], undefined);
      assert.equal(ui.path, archivedUrl);
      assert.deepEqual(server.unexpected, []);
    } finally { await ui.dispose(); }
  });
}

test("TASK-2574: without a selected destination a 409 cannot become ordinary admission", async t => {
  reset(); const server = fakeServer(t, null); server.setAck({ detail: "session_unavailable" }, 409);
  const ui = await mount([bot], `/chat/${bot}`);
  try {
    useChatUiStore.getState().setDraft(bot, "keep this unsent text");
    await act(async () => { await ui.apis.get(bot)!.sender.send(); }); await flush();
    assert.equal(server.chats.length, 0);
    assert.equal(getChatDraft(bot), "keep this unsent text");
    assert.ok(useChatStore.getState().getBotState(bot).messages.some(row => row.content.includes("select the conversation")));
    assert.deepEqual(server.unexpected, []);
  } finally { await ui.dispose(); }
});

for (const [status, detail, refused] of [
  [404, "Session not found", true], [410, "Session deleted", true],
  [404, "Not found", false], [502, "Session deleted", false],
] as const) {
  test(`TASK-2574: fallback ${status} ${detail} never retries; only authoritative rejection restores draft`, async t => {
    reset(); const server = fakeServer(t, null); server.refuseChat(status, detail);
    const ui = await mount();
    try {
      const text = "retain this when not admitted";
      useChatUiStore.getState().setDraft(boxA, text);
      await act(async () => { await ui.apis.get(bot)!.sender.send(); }); await flush();
      assert.deepEqual(server.chats.map(body => body.session_id), [A]);
      assert.equal(server.steers.length, 0);
      assert.equal(getChatDraft(boxA), refused ? text : "");
      if (refused) {
        const stream = ui.apis.get(bot)!.stream.getStreamsForBot(bot)[0];
        assert.match(stream.error ?? "", /open a conversation you can access/i);
      }
      assert.deepEqual(server.unexpected, []);
    } finally { await ui.dispose(); }
  });
}

test("TASK-1982: an image during a steerable turn queues as the next turn; a later text steer stays visible", async t => {
  reset(); const server = fakeServer(t, A); const ui = await mount();
  try {
    const trigger = { id: "original-B-trigger", role: "user" as const, content: "running prompt", timestamp: 1790000000 };
    await act(async () => {
      const store = useChatStore.getState();
      store.upsertMessage(bot, trigger);
      store.addActiveTurn(bot, "original-running-turn");
      store.setTurnMessageMapping(bot, "original-running-turn", trigger.id);
      store.setActiveStreamMessageId(bot, trigger.id);
    });
    const attachment = { assetId: "asset-1982", kind: "image" as const, mimeType: "image/webp", urls: {} } as unknown as MessageAttachment;
    await act(async () => { await ui.apis.get(bot)!.sender.send("look at this", { attachments: [attachment] }); });
    await flush();
    assert.equal(server.steers.length, 0, "an image never steers the live run");
    assert.equal(server.chats.length, 1, "it goes through ordinary admission, which queues it");
    await act(async () => server.queued(0)); await flush();
    const imageId = server.chats[0].user_message_id;
    let rows = useChatStore.getState().getBotState(bot).messages;
    assert.ok(!rows.some(row => row.id?.startsWith("error-")), "no dead-end error bubble");
    assert.ok(rows.some(row => row.id === imageId && row.interruptSourceMessageId === undefined), "the image is its own queued prompt");

    await send(ui, "steering broke?");
    assert.equal(server.steers.length, 1);
    const steerId = server.steers[0].messageId;
    rows = useChatStore.getState().getBotState(bot).messages;
    const projected = projectInterruptTimeline(rows);
    assert.ok(projected.interruptsBySourceMessageId[trigger.id]?.some(i => i.message.id === steerId), "steer renders in the running turn");
    assert.ok(!assistantFollowUpUserIds(projected.visibleMessages).has(trigger.id), "the running turn keeps its in-flight host");
    assert.deepEqual(server.unexpected, []);
  } finally { await ui.dispose(); }
});

test("TASK-1982: a local send notice after a running prompt does not hide that turn or its steers", async t => {
  reset(); const server = fakeServer(t, A); const ui = await mount();
  try {
    const trigger = { id: "original-B-trigger", role: "user" as const, content: "running prompt", timestamp: 1790000000 };
    await act(async () => {
      const store = useChatStore.getState();
      store.upsertMessage(bot, trigger);
      store.addActiveTurn(bot, "original-running-turn");
      store.setTurnMessageMapping(bot, "original-running-turn", trigger.id);
      store.setActiveStreamMessageId(bot, trigger.id);
    });
    server.setAck({ ok: true }); // no canonical session: an uncertain ACK notice
    await send(ui, "first steer fails");
    let rows = useChatStore.getState().getBotState(bot).messages;
    const notice = rows.find(row => row.id?.startsWith("error-steer-"));
    assert.ok(notice?.localNotice, "the failure notice is flagged local");
    server.setAck({ ok: true, session_id: A, persisted: true });
    await send(ui, "u broke?");
    rows = useChatStore.getState().getBotState(bot).messages;
    const projected = projectInterruptTimeline(rows);
    const steered = projected.interruptsBySourceMessageId[trigger.id]?.map(i => i.message.content) ?? [];
    assert.ok(steered.includes("u broke?"));
    assert.ok(!assistantFollowUpUserIds(projected.visibleMessages).has(trigger.id), "the notice is not the turn's reply");
  } finally { await ui.dispose(); }
});

for (const roster of [undefined, [{ slug: bot, bot_type: "chat" }]]) test(roster
  ? "TASK-4439: a third quick message to a chat bot goes out while two turns are live"
  : "TASK-3718: a send before the bot roster loads still steers a live turn", async t => {
  reset(); const server = fakeServer(t, A);
  server.setAck({ ok: true, persisted: true, session_id: A });
  rosterAgent = false;
  const ui = await mount([bot], archivedUrl, roster);
  try {
    await act(async () => { for (const id of roster ? ["turn-1", "turn-2"] : ["original-running-turn"]) useChatStore.getState().addActiveTurn(bot, id); });
    await send(ui, "one more");
    assert.equal(server.steers.length, roster ? 0 : 1); assert.equal(server.chats.length, roster ? 1 : 0);
    if (!roster) assert.equal(server.steers[0].turnId, "original-running-turn");
    assert.deepEqual(server.unexpected, []);
  } finally { rosterAgent = true; await ui.dispose(); }
});
