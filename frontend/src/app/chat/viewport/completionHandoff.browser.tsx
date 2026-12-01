// Isolated mounted MessageList fixture; API is intercepted by the runner. No bot turns.
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageList from '../MessageList';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import type { ToolActivityCall } from '../activity/agentActivity';
import { useChatScrollLock } from './useChatScrollLock';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

const noop = () => {};
const frames = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame); };
const author = canonicalMessageAuthor('bot', 'handoff-fixture');
const content = 'Before tool calls.\n\n' + 'After the completed tools.\n\n'.repeat(8);
const finalContent = content + 'Final streamed paragraph.\n\n'.repeat(4);
const prompt: Message = { id: 'handoff-user', role: 'user', content: 'Fixture only', timestamp: '2026-11-01T15:00:00Z', animate: false };
const calls: ToolActivityCall[] = Array.from({ length: 12 }, (_, i) => ({
  key: `handoff-call-${i}`, toolUseId: `handoff-call-${i}`, turnId: 'handoff-turn',
  messageId: prompt.id!, createdAt: '2026-11-01T15:00:00Z', index: i + 1, iteration: 1,
  name: ['Read', 'Read', 'Bash', 'Bash', 'mcp__fixture__inspect', 'mcp__fixture__inspect', 'Bash', 'Read', 'Bash', 'mcp__fixture__inspect', 'Read', 'Read'][i],
  arguments: { command: 'Read-only synthetic fixture command\n'.repeat(5), path: '/fixture/sample.ts' },
  result: 'Synthetic output line\n'.repeat(12), status: 'completed', textOffset: 19,
}));
const history: Message[] = Array.from({ length: 50 }, (_, i) => ({ id: `handoff-history-${i}`, role: i % 2 ? 'assistant' : 'user', content: `Historical row ${i}.\n\n${'Existing content. '.repeat(16)}`, timestamp: `2026-11-01T14:${String(i).padStart(2, '0')}:00Z`, animate: false }));
type Api = { grow: () => void; commit: () => void; refresh: () => void; controller: ReturnType<typeof useChatScrollLock>; container: HTMLDivElement };
function Fixture({ bot, expose }: { bot: string; expose: (api: Api) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const [completed, setCompleted] = useState(false);
  const messages = useChatStore(s => s.bots[bot].messages);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: !completed });
  useLayoutEffect(() => expose({ controller, container: scroll.current!, grow: () => useChatStore.getState().setPartialResponse(bot, prompt.id!, finalContent), commit: () => {
    useChatStore.getState().upsertMessage(bot, { id: 'handoff-assistant', clientKey: 'handoff-assistant', role: 'assistant', content: finalContent, replyToMessageId: prompt.id, timestamp: '2026-11-01T15:01:00Z', completedAt: '2026-11-01T15:01:00Z', animate: false, author,
      tokenUsage: { input_tokens: 1000, output_tokens: 100, cache_read_tokens: 0, cache_creation_tokens: 0 } });
    useChatStore.getState().clearPartialResponse(bot, prompt.id!);
    setCompleted(true);
  }, refresh: () => useChatStore.getState().setMessages(bot, useChatStore.getState().bots[bot].messages.map(m => ({ ...m, id: m.id === 'handoff-assistant' ? 'handoff-server' : m.id }))) }));
  return <div style={{ height: 700, display: 'flex', flexDirection: 'column' }}><MessageList
    messages={messages} activityForMessage={{ [prompt.id!]: calls }} selectedBotPendingTurns={completed ? new Map() : new Map([['handoff-turn', prompt.id!]])}
    hasMore={false} oldestTimestamp={null} isStreaming={!completed} isLoading={false} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={completed ? null : prompt.id!} lastAnimation={null} selectedBot={bot}
    selectedBotAuthor={author} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsStreaming={noop} setIsLoading={noop} openLightbox={noop}
    sessionId={null} commitChangedFiles={async () => {}} /></div>;
}

export async function verifyCompletionHandoff(width = 1440, locked = true, keep = false, historical = false, capture?: (phase: string) => Promise<void>) {
  const bot = `handoff-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const store = useChatStore.getState();
  store.setMessages(bot, [...history, prompt]); store.setPartialResponse(bot, prompt.id!, content);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  flushSync(() => root.render(<QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider><Fixture bot={bot} expose={v => { api = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider>));
  await frames(12);
  const card = () => host.querySelector<HTMLElement>('[data-scroll-anchor="tool:handoff-call-8"]')!;
  const allCards = () => [...host.querySelectorAll<HTMLElement>('[data-tool-expanded]')];
  // Use actual Request disclosure in Med, and separately expand a different card.
  const target = card() ?? allCards()[8];
  if (!target) throw new Error(`No tool fixture: ${host.innerText.slice(-3500)}; partial=${useChatStore.getState().bots[bot]?.partialResponseByUserMsgId[prompt.id!]}`);
  const request = target.querySelector<HTMLDetailsElement>('[data-tool-request]');
  if (request && !request.open) { request.querySelector('summary')!.click(); await frames(); }
  const expandedCard = allCards()[9];
  if (expandedCard?.dataset.toolExpanded !== 'true') { expandedCard?.querySelector<HTMLElement>('[role="button"]')?.click(); await frames(); }
  api.controller.unlockAndFollow({ settle: true }); await frames(8);
  if (locked) {
    api.controller.setScrollSuspended(true);
    api.container.scrollTop += target.getBoundingClientRect().top - api.container.getBoundingClientRect().top - 70;
    await frames(); api.controller.setScrollSuspended(false); api.controller.lock(); await frames();
  }
  if (historical) {
    api.controller.setScrollSuspended(true);
    api.container.scrollTop = 500;
    await frames(); api.controller.setScrollSuspended(false); api.controller.lock(); await frames();
  }
  const before = allCards();
  const historicalNodes = [...host.querySelectorAll('[data-msg-id^="handoff-history"]')];
  const reader = historical ? historicalNodes.find(node => node.getBoundingClientRect().bottom > api.container.getBoundingClientRect().top) : null;
  const sample = () => ({ cards: allCards().length, sameCards: allCards().filter((node, i) => node === before[i]).length,
    historicalTop: reader?.getBoundingClientRect().top, historicalConnected: reader?.isConnected,
    top: (card() ?? allCards()[8])?.getBoundingClientRect().top, scrollTop: api.container.scrollTop,
    scrollHeight: api.container.scrollHeight, gap: api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop,
    requestOpen: (card() ?? allCards()[8])?.querySelector<HTMLDetailsElement>('[data-tool-request]')?.open,
    expanded: allCards()[9]?.dataset.toolExpanded, opacity: getComputedStyle(api.container).opacity,
    mountedHistory: historicalNodes.filter(node => node.isConnected).length });
  const growthBefore = sample();
  flushSync(() => api.grow());
  await new Promise(resolve => setTimeout(resolve, 180)); await frames();
  const growthAfter = sample();
  await capture?.('live');
  const initial = sample();
  const samples = [initial];
  flushSync(() => api.commit()); samples.push(sample());
  for (let i = 0; i < 12; i++) { await frames(1); samples.push(sample()); }
  flushSync(() => api.refresh());
  await frames(4); samples.push(sample());
  await capture?.('terminal');
  const checks = {
    mountedIdentity: historical || samples.every(s => s.sameCards === 12),
    requestPreserved: historical || samples.every(s => s.requestOpen === true),
    expansionPreserved: historical || samples.every(s => s.expanded === 'true'),
    noBlankFrame: samples.every(s => s.opacity === '1' && (historical ? s.mountedHistory > 0 : s.cards === 12)),
    scrollStable: samples.every(s => historical ? s.historicalConnected && Math.abs(s.historicalTop! - initial.historicalTop!) <= 1 : locked ? Math.abs(s.top! - initial.top!) <= 1 : Math.abs(s.gap) <= 1),
    streamingStable: historical ? growthAfter.historicalConnected && Math.abs(growthAfter.historicalTop! - growthBefore.historicalTop!) <= 1 : growthAfter.sameCards === 12 && (locked ? Math.abs(growthAfter.top! - growthBefore.top!) <= 1 : Math.abs(growthAfter.gap) <= 1),
    footerPresent: historical || !!host.querySelector('[data-turn-stats]'),
  };
  const result = { width, locked, historical, checks, initial, growthBefore, growthAfter, samples, historicalCount: historicalNodes.length };
  if (!keep) { flushSync(() => root.unmount()); client.clear(); host.remove();
    useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; }); }
  return result;
}
