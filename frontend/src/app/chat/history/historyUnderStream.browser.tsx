// TASK-2034. Run on dev Vite (see viewport/SCROLL_LOCK.md):
//   await (await import('/src/app/chat/history/historyUnderStream.browser.tsx')).runHistoryUnderStreamBrowserTests()
// Real scope effect, isolated fake bots, no backend writes.
import React, { useLayoutEffect } from "react";
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useChatHistory, type ChatHistoryApi, type UseChatHistoryArgs } from './useChatHistory';
import { useChatStore, type Message } from '../useChatStore';
import type { ChatStreamContextValue } from '../stream/ChatStreamContext';
import type { ResumeController } from '../stream/useResumeController';

const noop = () => {};
const frames = async () => { for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame); };
const settle = async () => { await frames(); await new Promise(r => setTimeout(r, 50)); await frames(); };
const apiRef: { current: ChatHistoryApi | null } = { current: null };
function Fixture(props: UseChatHistoryArgs) {
  const api = useChatHistory(props);
  useLayoutEffect(() => { apiRef.current = api; });
  return null;
}

type Case = { name: string; ok: boolean; detail?: unknown };

export async function runHistoryUnderStreamBrowserTests(): Promise<Case[]> {
  const results: Case[] = [];
  const streaming = new Set<string>();
  const historyFetches: string[] = [];
  const activityCalls: { incremental: boolean }[] = [];
  const hang = new Set<string>();
  const tails: Record<string, Message[]> = {};
  const turnLogs: Record<string, unknown[]> = {};
  const bots: string[] = [];
  const bot = (tag: string) => { const id = `under-stream-test-${tag}-${crypto.randomUUID()}`; bots.push(id); return id; };

  const originalFetch = window.fetch;
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    // Per-turn detail reads for this fixture's fake turns.
    if (url.pathname.includes('under-stream-turn-')) return Promise.resolve(Response.json({}));
    const id = url.searchParams.get('botId') ?? url.searchParams.get('bot_id') ?? '';
    if (!bots.includes(id)) return originalFetch(input, init);
    if (url.pathname.endsWith('/api/chat/history')) {
      historyFetches.push(id);
      if (hang.has(id)) return new Promise<Response>(() => {});
      return Promise.resolve(Response.json({ messages: tails[id] ?? [], has_more: false }));
    }
    return Promise.resolve(Response.json({ turns: turnLogs[id] ?? [], events: [], deliveries: [] }));
  };

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const args = (selectedBot: string): UseChatHistoryArgs => ({
    selectedBot, selectedUser: 'operator', sessionId: null, anchorMessageId: null,
    anyBotStreamActive: streaming.has(selectedBot),
    getPendingTurns: () => new Map(), bumpPendingTurns: noop, clearPendingTurns: noop,
    resumeController: { getResumeTurnId: () => null, setResumeTurnId: noop, stopIfPollingForBot: noop, start: noop } as unknown as ResumeController,
    fetchToolActivity: async (_m: Message[], _f?: boolean, incremental = false) => { activityCalls.push({ incremental }); },
    suppressResumeRef: { current: true }, isAgentBotRef: { current: false },
    chatStreamRef: { current: { getStreamsForBot: (b: string) => streaming.has(b) ? [{ status: 'streaming' }] : [] } as unknown as ChatStreamContextValue },
    bufferedTurnCompleteRef: { current: [] }, lastBackgroundSyncRef: { current: {} },
    setPendingActivityByMessageId: noop, setIsStreaming: noop, setIsLoading: noop, setLastAnimation: noop,
    scrollContainerRef: { current: null }, unlockAndFollow: noop, followBottom: noop,
    lockScroll: noop, updateScrollGeometry: noop, setScrollSuspended: noop,
  });
  const show = async (selectedBot: string) => { flushSync(() => root.render(<Fixture {...args(selectedBot)} />)); await settle(); };
  const store = () => useChatStore.getState();
  const t0 = Date.now() - 600_000;
  const at = (s: number) => new Date(t0 + s * 1000).toISOString();

  try {
    // 1. A stream started from outside this chat (Tasks dispatch, Feedback,
    // quick chat): only the live rows are in the store, history never loaded.
    const live = bot('live');
    store().upsertMessage(live, { id: 'u-live', role: 'user', content: 'run it', timestamp: at(500) });
    store().upsertMessage(live, { id: 'a-live', role: 'assistant', content: 'streaming text so far', timestamp: at(501) });
    tails[live] = [
      { id: 'old-u', role: 'user', content: 'earlier question', timestamp: at(10) },
      { id: 'old-a', role: 'assistant', content: 'earlier answer', timestamp: at(11) },
      { id: 'u-live', role: 'user', content: 'run it', timestamp: at(500) },
      { id: 'a-live', role: 'assistant', content: 'server partial', timestamp: at(501) },
    ];
    streaming.add(live);
    await show(live);
    const rows = store().getBotState(live).messages;
    const ids = rows.map(m => m.id);
    results.push({
      name: 'switch to a streaming bot with unloaded history fills it in under the stream',
      ok: historyFetches.includes(live) && ids.join(',') === 'old-u,old-a,u-live,a-live'
        && rows.find(m => m.id === 'a-live')?.content === 'streaming text so far'
        && store().getBotState(live).historyLoaded && apiRef.current?.isLoadingHistory === false
        && activityCalls.length > 0 && activityCalls.every(c => c.incremental),
      detail: { ids, activityCalls, loading: apiRef.current?.isLoadingHistory },
    });

    // 2. Away and back while still streaming: loaded now, no refetch.
    const other = bot('other');
    tails[other] = [{ id: 'o-1', role: 'user', content: 'hi', timestamp: at(1) }];
    await show(other);
    const before = historyFetches.filter(b => b === live).length;
    await show(live);
    results.push({
      name: 're-entering the streaming bot after its history loaded does not refetch',
      ok: historyFetches.filter(b => b === live).length === before
        && store().getBotState(live).messages.length === 4,
      detail: { before, after: historyFetches.filter(b => b === live).length },
    });

    // 3. Leaving a bot mid-load for a streaming bot must not strand the curtain.
    const slow = bot('slow');
    hang.add(slow);
    await show(slow);
    const curtainUp = apiRef.current?.isLoadingHistory === true;
    const live2 = bot('live2');
    store().upsertMessage(live2, { id: 'u2', role: 'user', content: 'go', timestamp: at(600) });
    tails[live2] = [{ id: 'u2', role: 'user', content: 'go', timestamp: at(600) }];
    streaming.add(live2);
    await show(live2);
    results.push({
      name: 'switching from a pending load to a streaming bot clears the loading curtain',
      ok: curtainUp && apiRef.current?.isLoadingHistory === false,
      detail: { curtainUp, after: apiRef.current?.isLoadingHistory },
    });

    // 4. Empty /v1/history tail, real turn logs: the running turn's partial
    // must not be synthesized over the live rows (Codex r1).
    const fresh = bot('fresh');
    store().upsertMessage(fresh, { id: 'u-run', role: 'user', content: 'still running', timestamp: at(700) });
    store().upsertMessage(fresh, { id: 'a-run', role: 'assistant', content: 'live text', timestamp: at(701) });
    tails[fresh] = [];
    turnLogs[fresh] = [
      { id: 'under-stream-turn-old', trigger_message_id: 'u-done', user_prompt: 'finished prompt',
        response_preview: 'finished answer', created_at: at(100), ended_at: at(105) },
      { id: 'under-stream-turn-run', trigger_message_id: 'u-run', assistant_message_id: 'a-run',
        user_prompt: 'still running', response_preview: 'stale partial', created_at: at(700), ended_at: null },
    ];
    streaming.add(fresh);
    await show(fresh);
    const freshRows = store().getBotState(fresh).messages;
    results.push({
      name: 'empty history tail with a running turn log keeps the live rows as the only copy of that turn',
      ok: freshRows.map(m => m.id).join(',') === 'u-done,under-stream-turn-old-assistant,u-run,a-run'
        && freshRows.find(m => m.id === 'a-run')?.content === 'live text'
        && !freshRows.find(m => m.id === 'a-run')?.completedAt,
      detail: freshRows.map(m => [m.id, m.content]),
    });
  } finally {
    window.fetch = originalFetch;
    flushSync(() => root.unmount());
    host.remove();
    // Only the isolated test buckets; never touch a real bot's messages.
    useChatStore.setState(state => { const next = { ...state.bots }; for (const b of bots) delete next[b]; return { bots: next }; });
  }
  return results;
}
