// TASK-3739 regression: in a one-message chat the first bubble starts below the
// top bar, before, during and after the reply, and a chat shorter than its pane
// has nothing to scroll.
// Run against dev Vite (no backend writes, every query disabled) with the browser
// window at 1440 and again at 390 (the width handles exist from 768 px up):
// await (await import('/src/app/chat/viewport/firstMessageClearsBar.browser.tsx')).verifyFirstMessageClearsBar()
import React, { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageList from '../MessageList';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import { useChatScrollLock } from './useChatScrollLock';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

const noop = () => {};
const frame = () => new Promise(requestAnimationFrame);
const author = canonicalMessageAuthor('bot', 'first-fixture');
const prompt: Message = { id: 'first-user', role: 'user', content: 'Hello', timestamp: '2026-11-01T15:00:00Z', animate: false };
const reply = 'One short sentence.';

function Fixture({ bot, live, composer, expose }: { bot: string; live: boolean; composer: number; expose: (el: HTMLDivElement) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = useChatStore(s => s.bots[bot].messages);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: live });
  useLayoutEffect(() => expose(scroll.current!));
  return <div style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={messages} activityForMessage={{}} selectedBotPendingTurns={live ? new Map([['first-turn', prompt.id!]]) : new Map()}
    hasMore={false} oldestTimestamp={null} isStreaming={live} isLoading={false} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={live ? prompt.id! : null} selectedBot={bot}
    selectedBotAuthor={author} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsStreaming={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} />
    <div data-fixture-composer style={{ height: composer, flexShrink: 0 }} /></div>;
}

export async function verifyFirstMessageClearsBar() {
  const bot = `first-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  const store = useChatStore.getState();
  store.setMessages(bot, []);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let pane!: HTMLDivElement;
  const render = (live: boolean, composer: number) => flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
    <Fixture bot={bot} live={live} composer={composer} expose={el => { pane = el; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;height:calc(var(--app-nav-height, 56px) + var(--event-row-offset, 0px))';
  host.append(probe);
  const barBottom = probe.offsetHeight;
  probe.remove();
  const samples: { phase: string; top: number | null; scrollTop: number; extra: number }[] = [];
  const watch = async (phase: string, frames = 30) => {
    for (let i = 0; i < frames; i++) {
      await frame();
      const row = pane.querySelector<HTMLElement>('[data-msg-id]');
      samples.push({ phase, top: row && row.getBoundingClientRect().top, scrollTop: pane.scrollTop, extra: pane.scrollHeight - pane.clientHeight });
    }
  };
  // The composer is taller than the top bar, as in every real chat.
  const composer = barBottom + 70;
  render(false, composer);
  await watch('empty');
  flushSync(() => store.setMessages(bot, [prompt]));
  await watch('sent');
  render(true, composer);
  await watch('waiting');
  flushSync(() => store.setPartialResponse(bot, prompt.id!, reply));
  await watch('streaming');
  render(true, composer + 60);
  await watch('taller composer');
  flushSync(() => {
    store.upsertMessage(bot, { id: 'first-assistant', role: 'assistant', content: reply, replyToMessageId: prompt.id,
      timestamp: '2026-11-01T15:01:00Z', completedAt: '2026-11-01T15:01:00Z', animate: false, author });
    store.clearPartialResponse(bot, prompt.id!);
  });
  render(false, composer);
  await watch('replied', 180); // past the 2 s follow-room grace
  const handles = [...pane.querySelectorAll<HTMLElement>('[title^="Drag to resize"]')].filter(el => el.offsetHeight > 0);
  const withMessage = samples.filter(s => s.phase !== 'empty');
  const settled = samples.at(-1)!;
  const checks = {
    firstMessageBelowBar: withMessage.every(s => s.top !== null && s.top >= barBottom),
    shortChatHasNothingToScroll: settled.extra === 0 && settled.scrollTop === 0,
    // The drag strips still reach down the whole pane, not just the messages.
    handlesFillPane: window.innerWidth < 768 ? handles.length === 0
      : handles.length === 2 && handles.every(el => Math.abs(el.offsetHeight - (pane.clientHeight - 16)) <= 1),
  };
  flushSync(() => root.unmount()); client.clear(); host.remove();
  useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; });
  return { width: window.innerWidth, ok: Object.values(checks).every(Boolean), checks, barBottom,
    phases: samples.filter((s, i) => i === 0 || JSON.stringify(s) !== JSON.stringify(samples[i - 1])) };
}
