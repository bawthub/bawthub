// Browser integration of the REAL scope effect, not a copy of its conditions.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useChatHistory, type UseChatHistoryArgs } from './useChatHistory';
import { useChatStore } from '../useChatStore';
import type { ChatStreamContextValue } from '../stream/ChatStreamContext';
import type { ResumeController } from '../stream/useResumeController';
const noop = () => {};
const frames = async () => { for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame); };
function Fixture(props: UseChatHistoryArgs) { useChatHistory(props); return null; }

export async function runHistoryScrollBrowserTests() {
  const results = [];
  for (const { selectedUser, cached } of ['operator', ''].flatMap(selectedUser => [true, false].map(cached => ({ selectedUser, cached })))) {
    const selectedBot = `scroll-history-test-${crypto.randomUUID()}`;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let active = true;
    let unlocks = 0;
    let follows = 0;
    const messages = [{ id: 'test-user', role: 'user' as const, content: 'test', timestamp: Date.now() }];
    const store = useChatStore.getState();
    store.setMessages(selectedBot, messages);
    store.setHistoryLoaded(selectedBot, cached);
    const originalFetch = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.searchParams.get('botId') === selectedBot || url.searchParams.get('bot_id') === selectedBot) {
        return Promise.resolve(Response.json({ messages, has_more: false, turns: [] }));
      }
      return originalFetch(input, init);
    };
    const args: UseChatHistoryArgs = {
      selectedBot, selectedUser, sessionId: null, anchorMessageId: null, anyBotStreamActive: true,
      getPendingTurns: () => new Map(), bumpPendingTurns: noop, clearPendingTurns: noop,
      resumeController: { getResumeTurnId: () => null, setResumeTurnId: noop, stopIfPollingForBot: noop } as unknown as ResumeController,
      fetchToolActivity: async () => {}, suppressResumeRef: { current: true }, isAgentBotRef: { current: true },
      chatStreamRef: { current: { getStreamsForBot: () => active ? [{ status: 'streaming' }] : [] } as unknown as ChatStreamContextValue },
      bufferedTurnCompleteRef: { current: [] }, lastBackgroundSyncRef: { current: { [selectedBot]: Date.now() } },
      setPendingActivityByMessageId: noop, setIsStreaming: noop, setIsLoading: noop, setLastAnimation: noop,
      scrollContainerRef: { current: null }, unlockAndFollow: () => { unlocks++; }, followBottom: () => { follows++; },
      lockScroll: noop, updateScrollGeometry: noop, setScrollSuspended: noop,
    };
    try {
      flushSync(() => root.render(<Fixture {...args} />));
      await frames();
      const initialUnlocks = unlocks;
      active = false;
      flushSync(() => root.render(<Fixture {...args} anyBotStreamActive={false} />));
      await frames();
      results.push({ name: `reopened live chat completion (${selectedUser || 'no user filter'}, cached=${cached})`, ok: initialUnlocks === 1 && unlocks === initialUnlocks && follows > 0, initialUnlocks, unlocks, follows });
    } finally {
      window.fetch = originalFetch;
      flushSync(() => root.unmount());
      host.remove();
      // Only the isolated test bucket; never touch a real bot's messages.
      useChatStore.setState(state => { const bots = { ...state.bots }; delete bots[selectedBot]; return { bots }; });
    }
  }
  return results;
}
