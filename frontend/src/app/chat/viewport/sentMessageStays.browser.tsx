// TASK-3743 regression: a sent message never leaves the screen while its turn
// starts. Every agent send is queued for a moment before the bot picks it up;
// that moment used to pull the row out of the list and put it back, and in a new
// chat "Start a conversation" came back in between.
// Run against dev Vite (no backend writes, every query disabled) at 1440 and 390:
// await (await import('/src/app/chat/viewport/sentMessageStays.browser.tsx')).verifySentMessageStays()
import React, { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageList from '../MessageList';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import { useOrdinaryQueuedDeliveries } from '../turns/ordinaryQueuedDeliveries';
import { applyStartingLifecycle, useStartingOrdinaryTurns } from '../turns/startingQueuedTurns';
import type { WaitReason } from '../turns/queuedWaitReason';
import { useChatScrollLock } from './useChatScrollLock';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

const noop = () => {};
const frame = () => new Promise(requestAnimationFrame);
const author = canonicalMessageAuthor('bot', 'first-fixture');
const row = (id: string, role: Message['role'], minute: number): Message => ({ id, role, content: `Text of ${id}`,
  timestamp: `2026-11-01T15:0${minute}:00Z`, animate: false, ...(role === 'assistant' ? { author } : {}) });
const earlier = [row('old-user', 'user', 0), { ...row('old-reply', 'assistant', 1), replyToMessageId: 'old-user' }];
const sent = row('sent', 'user', 2);
const DELIVERY = 'sent-delivery';

function Fixture({ bot, running, expose }: { bot: string; running: string | null; expose: (el: HTMLDivElement) => void }) {
  const live = running !== null;
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = useChatStore(s => s.bots[bot].messages);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: live });
  useLayoutEffect(() => expose(scroll.current!));
  return <div style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={messages} activityForMessage={{}} selectedBotPendingTurns={live ? new Map([['send-turn', running]]) : new Map()}
    hasMore={false} oldestTimestamp={null} isStreaming={live} isLoading={false} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={running} selectedBot={bot}
    selectedBotAuthor={author} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsStreaming={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} />
    <div style={{ height: 120, flexShrink: 0 }} /></div>;
}

async function run(history: Message[], script: (step: Step) => Promise<void>) {
  const bot = `sent-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  useChatStore.getState().setMessages(bot, history);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let pane!: HTMLDivElement;
  const samples: Sample[] = [];
  let first: Element | null = null;
  const step: Step = async (phase, running, change) => {
    flushSync(() => {
      change?.(bot);
      root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
        <Fixture bot={bot} running={running} expose={el => { pane = el; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>);
    });
    for (let i = 0; i < 15; i++) {
      await frame();
      const el = pane.querySelector('[data-msg-id="sent"]');
      first ??= el;
      samples.push({ phase, top: el && Math.round(el.getBoundingClientRect().top - pane.getBoundingClientRect().top), sameNode: el === first,
        held: !!el?.closest('[data-held-sends]'), empty: pane.textContent!.includes('Start a conversation'),
        belowReply: !!el && [...pane.querySelectorAll('[data-index]')].every(r => r === el || r.getBoundingClientRect().bottom <= el.getBoundingClientRect().top + 1) });
    }
  };
  try { await script(step); } finally {
    flushSync(() => root.unmount()); client.clear(); host.remove();
    useOrdinaryQueuedDeliveries.getState().retire(sent.id!, DELIVERY);
    useStartingOrdinaryTurns.getState().end(sent.id!, DELIVERY);
    useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; });
  }
  return samples;
}
type Sample = { phase: string; top: number | null; sameNode: boolean; held: boolean; empty: boolean; belowReply: boolean };
type Step = (phase: string, running: string | null, change?: (bot: string) => void) => Promise<void>;

const paint = (bot: string) => useChatStore.getState().upsertMessage(bot, sent);
/** The queued receipt, as notifyOrdinaryQueueReceipt applies it. */
const queue = (reason: WaitReason | null = null) => (bot: string) => {
  applyStartingLifecycle('QUEUED', sent.id!, bot, DELIVERY, reason);
  useOrdinaryQueuedDeliveries.getState().queued(sent.id!, bot, DELIVERY, reason);
};
const dispatch = (bot: string) => {
  applyStartingLifecycle('DISPATCHING', sent.id!, bot, DELIVERY);
  useOrdinaryQueuedDeliveries.getState().retire(sent.id!, DELIVERY);
};
const starts = async (step: Step) => {
  await step('sent', sent.id!, paint);
  await step('queued', null, queue());
  await step('dispatching', null, dispatch);
  await step('running', sent.id!, () => useStartingOrdinaryTurns.getState().end(sent.id!, DELIVERY));
  await step('replied', null, bot => useChatStore.getState().upsertMessage(bot, { ...row('reply', 'assistant', 3), replyToMessageId: sent.id }));
};

export async function verifySentMessageStays() {
  const fresh = await run([], starts);
  const later = await run(earlier, starts);
  const frozen = await run([], async step => {
    await step('sent', sent.id!, paint);
    await step('held', null, queue({ kind: 'system_hold' } as WaitReason));
  });
  // TASK-3660 stays: a send waiting behind a running turn sits below its reply.
  const waiting = await run([row('old-user', 'user', 0)], async step => {
    await step('running', 'old-user', bot => useChatStore.getState().setPartialResponse(bot, 'old-user', 'Still working.'));
    await step('queued', 'old-user', bot => { paint(bot); queue()(bot); });
  });
  const stays = (s: Sample[]) => s.every(x => x.top !== null && x.sameNode && !x.held && !x.empty);
  const checks = {
    firstSendStays: stays(fresh) && new Set(fresh.map(x => x.top)).size === 1,
    laterSendStays: stays(later),
    heldFirstSendHasNoEmptyState: frozen.every(x => x.top !== null && !x.empty) && new Set(frozen.map(x => x.top)).size === 1,
    waitingSendIsBelowRunningReply: waiting.filter(x => x.phase === 'queued').every(x => x.held && x.belowReply),
  };
  const phases = (s: Sample[]) => s.filter((x, i) => i === 0 || JSON.stringify(x) !== JSON.stringify(s[i - 1]));
  return { width: window.innerWidth, ok: Object.values(checks).every(Boolean), checks,
    fresh: phases(fresh), later: phases(later), frozen: phases(frozen), waiting: phases(waiting) };
}
