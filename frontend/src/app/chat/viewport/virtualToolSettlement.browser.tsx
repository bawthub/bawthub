// Production MessageList/virtualizer handoff; runner intercepts all APIs.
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
import type { ToolCardDensity } from '../toolCardDensity';
import { createLayoutFrameSampler } from './layoutFrame.browser';

const noop = () => {};
const frames = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame); };
const author = canonicalMessageAuthor('bot', 'virtual-settlement-fixture');
const prompt: Message = { id: 'virtual-settlement-user', role: 'user', content: 'Fixture only', timestamp: '2026-11-01T15:00:00Z', animate: false };
const text = 'Before tool calls.\n\n';
const calls: ToolActivityCall[] = ['Bash', 'mcp__fixture__inspect', 'shell', 'Read', 'Read', 'Read'].map((name, i) => ({
  key: `virtual-settlement-${i}`, toolUseId: `virtual-settlement-${i}`, turnId: 'virtual-settlement-turn', messageId: prompt.id!,
  createdAt: '2026-11-01T15:00:00Z', index: i + 1, iteration: 1, name, provider: name === 'shell' ? 'codex' : undefined,
  arguments: { command: 'Synthetic command\n'.repeat(8), file_path: '/fixture/sample.txt' },
  result: 'Synthetic output line\n'.repeat(14), status: 'pending', textOffset: text.length,
}));
const history: Message[] = Array.from({ length: 50 }, (_, i) => ({ id: `virtual-settlement-history-${i}`, role: i % 2 ? 'assistant' : 'user',
  content: `Historical row ${i}.\n\n${'Existing content. '.repeat(16)}`, timestamp: `2026-11-01T14:${String(i).padStart(2, '0')}:00Z`, animate: false }));
type Api = { controller: ReturnType<typeof useChatScrollLock>; container: HTMLDivElement; update: (complete: boolean) => void; commit: () => void };
function Fixture({ bot, expose }: { bot: string; expose: (api: Api) => void }) {
  const scroll = useRef<HTMLDivElement>(null), end = useRef<HTMLDivElement>(null);
  const [committed, setCommitted] = useState(false);
  const [current, setCalls] = useState(calls);
  const messages = useChatStore(s => s.bots[bot].messages);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: !committed });
  const update = (complete: boolean) => setCalls(prev => prev.map((call, i) => i === 4 ? { ...call, status: complete ? 'completed' : 'pending', result: complete ? 'Done' : calls[4].result } : call));
  useLayoutEffect(() => expose({ controller, container: scroll.current!, update, commit: () => {
    update(true);
    useChatStore.getState().upsertMessage(bot, { id: 'virtual-settlement-answer', clientKey: 'virtual-settlement-answer', role: 'assistant', content: text,
      replyToMessageId: prompt.id, timestamp: '2026-11-01T15:01:00Z', animate: false, author });
    useChatStore.getState().clearPartialResponse(bot, prompt.id!); setCommitted(true);
  } }));
  return <div style={{ height: 700, display: 'flex', flexDirection: 'column' }}><MessageList
    messages={messages} activityForMessage={{ [prompt.id!]: current }} selectedBotPendingTurns={committed ? new Map() : new Map([['virtual-settlement-turn', prompt.id!]])}
    hasMore={false} oldestTimestamp={null} isStreaming={!committed} isLoading={false} isLoadingHistory={false} isLoadingOlder={false} isLoadingActivity={false}
    historyPrimed activityError={null} activeStreamingMessageId={committed ? null : prompt.id!} lastAnimation={null} selectedBot={bot} selectedBotAuthor={author}
    selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0} scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor} handleUserScrollIntent={controller.noteUserScrollIntent}
    loadOlderMessages={noop} handleDeleteMessage={noop} handleAbortTurn={noop} handleAbortAgent={noop} setIsStreaming={noop} setIsLoading={noop}
    openLightbox={noop} sessionId={null} commitChangedFiles={async () => {}} /></div>;
}

export async function verifyVirtualToolSettlement(width: number, density: ToolCardDensity, locked: boolean) {
  const bot = `virtual-settlement-fixture-${crypto.randomUUID()}`, host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  useChatStore.getState().setMessages(bot, [...history, prompt]); useChatStore.getState().setPartialResponse(bot, prompt.id!, text);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } }), root = createRoot(host);
  let api!: Api;
  let layoutFrames: ReturnType<typeof createLayoutFrameSampler> | undefined;
  flushSync(() => root.render(<QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
    <Fixture bot={bot} expose={value => { api = value; }} />
  </ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider>));
  const card = (i: number) => host.querySelector<HTMLElement>(`[data-scroll-anchor="tool:virtual-settlement-${i}"]`)!;
  const traces: { phase: string; samples: ReturnType<typeof sample>[] }[] = [];
  const sample = () => {
    const natural = host.querySelector<HTMLElement>('[data-chat-natural-content]')!.offsetHeight;
    const floor = parseFloat((api.container.firstElementChild as HTMLElement).style.minHeight) || 0;
    return { time: performance.now(), natural, floor, room: Math.max(0, floor - natural), scrollTop: api.container.scrollTop,
      scrollHeight: api.container.scrollHeight, gap: api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop,
      top: card(3).getBoundingClientRect().top, changedHeight: card(4).offsetHeight,
      cards: host.querySelectorAll('[data-tool-expanded]').length, mode: api.controller.snapshotRef.current.mode };
  };
  const trace = async (phase: string, mutate: () => void, duration: number) => {
    const samples = [sample()]; flushSync(mutate); samples.push(sample()); const until = performance.now() + duration;
    do { await layoutFrames!.next(); samples.push(sample()); } while (performance.now() < until);
    traces.push({ phase, samples }); return samples;
  };
  try {
    await new Promise(resolve => setTimeout(resolve, 1300)); await frames(8);
    api.controller.unlockAndFollow({ settle: true }); await frames(8);
    if (locked) {
      api.controller.setScrollSuspended(true); api.container.scrollTop += card(3).getBoundingClientRect().top - 16;
      await frames(); api.controller.setScrollSuspended(false); api.controller.lock(); await frames();
    }
    layoutFrames = createLayoutFrameSampler();
    await layoutFrames.next();
    const nodes = calls.map((_, i) => card(i));
    const initial = sample();
    const live = await trace('live-card-shrink', () => api.update(true), 650);
    await trace('live-regrowth', () => api.update(false), 1200);
    const terminal = await trace('virtualized-commit-and-quiet', () => api.commit(), 4400);
    const holds = (samples: ReturnType<typeof sample>[]) => {
      const before = samples[0], shrink = before.changedHeight - samples.at(-1)!.changedHeight;
      return samples.slice(2).every(s => locked ? Math.abs(s.top - initial.top) <= 1
        : s.top - before.top <= Math.max(0, shrink - (api.container.clientHeight / 2 - before.room)) + 1);
    };
    return { fixture: 'MessageList', width, density, locked, initial, traces, checks: {
      liveHold: holds(live), terminalHold: holds(terminal.filter(s => s.time < terminal[0].time + 800)),
      lockedStable: !locked || traces.every(t => t.samples.slice(2).every(s => Math.abs(s.top - initial.top) <= 1 && s.mode === 'locked')),
      followingPinned: locked || traces.every(t => t.samples.slice(2).every(s => Math.abs(s.gap) <= 1)),
      identity: calls.every((_, i) => card(i) === nodes[i]), allCards: traces.every(t => t.samples.every(s => s.cards === calls.length)),
      roomBounded: locked || traces.every(t => t.samples.slice(2).every(s => s.room <= api.container.clientHeight / 2 + 1)),
      settled: locked || terminal.at(-1)!.room <= 1,
    } };
  } finally {
    layoutFrames?.dispose(); flushSync(() => root.unmount()); client.clear(); host.remove();
    useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; });
  }
}
