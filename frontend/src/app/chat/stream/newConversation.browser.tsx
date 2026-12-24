// TASK-1063: exercise the real send hooks + route selection without live turns.
// On dev: (await import('/src/app/chat/stream/newConversation.browser.tsx'))
//   .runNewConversationBrowserTests()
import React, { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSelectedThread } from "../threads/useSelectedThread";
import { useChatStore } from "../useChatStore";
import { useChatUiStore } from "../useChatUiStore";
import { useChatSenders } from "./useChatSenders";
import type { UseSendMessageArgs } from "./useSendMessage";

const OLD_THREAD = "d184849a-2785-49e4-93d9-65771fc8b4dd";
const OTHER_THREAD = "2184849a-2785-49e4-93d9-65771fc8b4dd";
type Sender = ReturnType<typeof useChatSenders>;
type StreamArgs = Parameters<UseSendMessageArgs["chatStream"]["startStream"]>[0];

export async function runNewConversationBrowserTests() {
  const bot = `new-conversation-test-${crypto.randomUUID()}`;
  const pinnedBot = `${bot}-pinned`;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const requests: StreamArgs[] = [];
  const results: Array<{ name: string; ok: boolean }> = [];
  let api: { sender: Sender; path: string; go: (path: string | number) => void };
  let finishStream: (() => void) | undefined;
  const chatStream: UseSendMessageArgs["chatStream"] = {
    streams: {}, activeStream: null,
    getStreamsForBot: () => [], cancelStream: () => {}, clearStream: () => {},
    startStream: (request) => {
      requests.push(request);
      return new Promise<void>((resolve) => { finishStream = resolve; });
    },
  };
  const imageAttach = {
    hasImages: false, images: [],
  } as unknown as UseSendMessageArgs["imageAttach"];

  function Fixture({ pinned = false, user = "test-user" }: { pinned?: boolean; user?: string }) {
    const params = useParams();
    const location = useLocation();
    const navigate = useNavigate();
    const thread = useSelectedThread();
    const selectedBot = pinned ? pinnedBot : params.bot!;
    const sender = useChatSenders({
      selectedBot, selectedUser: user, sessionId: pinned ? null : thread,
      isAgentBot: true, injectUserPrefix: false, ttsMode: false, isTouchDevice: true,
      imageAttach, chatStream, setInputValue: () => {}, setIsLoading: () => {},
      side: { sessionId: null, imageAttach, setInputValue: () => {} },
    });
    useLayoutEffect(() => {
      api = { sender, path: location.pathname + location.search,
        go: (path) => { if (typeof path === "number") void navigate(path); else void navigate(path); } };
    });
    return null;
  }
  function RouteProbe() {
    const location = useLocation();
    useLayoutEffect(() => { api = { ...api, path: location.pathname + location.search }; });
    return null;
  }
  let renderKey = 0;
  const mount = (path: string, pinned = false, user = "test-user") => {
    for (const request of requests) request.onStreamEnd?.({ ok: true, kind: "complete" });
    requests.length = 0;
    finishStream?.();
    finishStream = undefined;
    flushSync(() => root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter key={++renderKey} initialEntries={[path]}>
          <Routes>
            <Route path="/chat/:bot/:thread?" element={<Fixture pinned={pinned} user={user} />} />
            <Route path="/tasks" element={<RouteProbe />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ));
  };
  // React Router schedules location updates as transitions, outside flushSync.
  const settleRoute = () => new Promise<void>((resolve) => setTimeout(resolve, 50));
  const announce = (request: StreamArgs | undefined) => {
    if (!request) return;
    window.dispatchEvent(new CustomEvent("app:turn-announced", { detail: {
      _type: "turn_start", bot_id: request.botId, user_id: request.userId,
      trigger_message_id: request.userMessage.id, turn_id: `turn-${request.userMessage.id}`,
      role: "user", ts: Date.now() / 1000,
    } }));
  };
  const send = async (text: string, continuous = false, typed = false, accepted = true) => {
    if (typed) useChatUiStore.getState().setDraft(bot, text);
    let pending: Promise<void> | undefined;
    flushSync(() => { pending = (continuous ? api.sender.sendContinuous : api.sender.send)(typed ? undefined : text); });
    await pending;
    if (accepted && text.trimStart().startsWith("/new")) {
      announce(requests.at(-1));
      requests.at(-1)?.onStreamEnd?.({ ok: true, kind: "complete" });
    }
    await settleRoute();
  };
  const check = (name: string, ok: boolean) => {
    results.push({ name, ok });
    if (!ok) throw new Error(`${name}: ${JSON.stringify({ path: api.path, requests: requests.map(r => ({ message: r.userMessage.content, sessionId: r.sessionId })) })}`);
  };
  const archived = `/chat/${bot}/${OLD_THREAD}`;
  const continuous = `/chat/${bot}`;
  try {
    mount(`${archived}?message=old-message&task=TASK-test`);
    await send("/new", false, true, false);
    check("queued /new stays in its originating archived thread",
      api!.path === `${archived}?message=old-message&task=TASK-test` && requests[0]?.sessionId === null);
    announce(requests[0]);
    await settleRoute();
    check("exact /new start releases only the originating pane and old message anchor",
      api!.path === `${continuous}?task=TASK-test`);
    await send("can u finish");
    check("follow-up targets active session, not the archived transcript", requests[1]?.sessionId === null);

    mount(archived);
    await send("/new", true);
    check("menu continuous sender also releases the selected thread", api!.path === continuous && requests[0]?.sessionId === null);
    await send("next message");
    check("menu reset follow-up stays on active session", requests[1]?.sessionId === null);
    flushSync(() => api.go(-1));
    await settleRoute();
    check("handoff adds one history entry and leaves the old thread reachable", api!.path === archived);

    mount(archived);
    await send("  /new finish the work", false, false, false);
    check("message-bearing queued /new retains old selection", api!.path === archived && requests[0]?.sessionId === null);
    flushSync(() => api.go(`/chat/${bot}/${OTHER_THREAD}`));
    await settleRoute();
    announce(requests[0]);
    finishStream?.();
    await settleRoute();
    check("late exact turn start does not undo subsequent navigation", api!.path === `/chat/${bot}/${OTHER_THREAD}`);

    mount(archived);
    const originalAdd = window.addEventListener;
    const originalRemove = window.removeEventListener;
    const watchedStarts = new Set<EventListenerOrEventListenerObject>();
    window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (type === "app:turn-announced") watchedStarts.add(listener);
      originalAdd.call(window, type, listener, options);
    }) as typeof window.addEventListener;
    window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
      if (type === "app:turn-announced") watchedStarts.delete(listener);
      originalRemove.call(window, type, listener, options);
    }) as typeof window.removeEventListener;
    try {
      await send("/new queued for later", false, false, false);
      const pendingOffscreen = requests[0];
      check("queued /new watcher remains attached while originating pane is open", watchedStarts.size === 1);
      flushSync(() => api.go("/tasks"));
      await settleRoute();
      check("queued /new watcher retires on originating pane unmount", watchedStarts.size === 0);
      announce(pendingOffscreen);
      finishStream?.();
      await settleRoute();
      check("queued /new cannot navigate after originating pane unmounts", api!.path === "/tasks");
    } finally {
      window.addEventListener = originalAdd;
      window.removeEventListener = originalRemove;
    }

    mount(archived);
    await send("ordinary continuation");
    check("ordinary continuation keeps explicit session", api!.path === archived && requests[0]?.sessionId === OLD_THREAD);
    await send("/newsletter");
    check("command lookalikes do not navigate", api!.path === archived && requests[1]?.sessionId === OLD_THREAD);

    mount(`${continuous}?message=old-message`);
    await send("/new");
    check("already-continuous view does not navigate", api!.path === `${continuous}?message=old-message` && requests[0]?.sessionId === null);

    mount(archived, true);
    await send("/new", true);
    check("pinned bot reset does not redirect the other pane", api!.path === archived && requests[0]?.botId === pinnedBot && requests[0]?.sessionId === null);

    mount(archived);
    await send("   ");
    check("empty send does not navigate or start a turn", api!.path === archived && requests.length === 0);
    mount(archived, false, "");
    await send("/new");
    check("rejected unauthenticated send leaves selection intact", api!.path === archived && requests.length === 0);
    return results;
  } finally {
    for (const request of requests) request.onStreamEnd?.({ ok: true, kind: "complete" });
    finishStream?.();
    flushSync(() => root.unmount());
    client.clear();
    host.remove();
    for (const id of [bot, pinnedBot]) {
      useChatStore.getState().clearMessages(id);
      useChatUiStore.setState((state) => {
        const byBot = { ...state.byBot };
        delete byBot[id];
        return { byBot };
      });
    }
  }
}
