import React, { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useToolActivityFetch, type ToolActivityFetchApi } from './useToolActivityFetch';
import { useChatStore } from '../useChatStore';
function Fixture({ bot, expose }: { bot: string; expose: (api: ToolActivityFetchApi) => void }) {
  const api = useToolActivityFetch({ selectedBot: bot, selectedUser: 'operator', isAgentBotRef: { current: true } });
  useLayoutEffect(() => expose(api));
  return null;
}
export async function runActivityRefreshBrowserTest() {
  const bot = `reader-refresh-test-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const originalFetch = window.fetch;
  let api!: ToolActivityFetchApi;
  const message = { id: crypto.randomUUID(), role: 'user' as const, content: 'fixture', timestamp: Date.now() };
  const store = useChatStore.getState();
  store.setMessages(bot, [message]);
  store.upsertToolCall(bot, message.id!, { name: 'Read', messageId: message.id!, turnId: 'fixture-turn', status: 'completed', result: 'Do not remove the reader’s tool result' });
  const originalCalls = store.getBotState(bot).activityByMessageId[message.id!];
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname === '/api/chat/tool-calls' && url.searchParams.get('botId') === bot) {
      return Promise.resolve(new Response('intentional fixture failure', { status: 503 }));
    }
    return originalFetch(input, init);
  };
  try {
    flushSync(() => root.render(<Fixture bot={bot} expose={next => { api = next; }} />));
    await api.fetchToolActivity([message], true, false);
    for (let i = 0; i < 60 && !api.activityError; i++) await new Promise(requestAnimationFrame);
    return { name: 'failed background tool refresh preserves rendered activity', ok: useChatStore.getState().getBotState(bot).activityByMessageId[message.id!] === originalCalls && api.activityError === 'Tool activity unavailable' };
  } finally {
    window.fetch = originalFetch;
    flushSync(() => root.unmount());
    host.remove();
    useChatStore.setState(state => { const bots = { ...state.bots }; delete bots[bot]; return { bots }; });
  }
}
