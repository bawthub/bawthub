// TASK-4147: the chat's own width picks the message layout, not the window's.
// In a narrow pane both sides drop the avatar column and carry the avatar above
// the bubble, except the user's own on a phone (TASK-4259): that column keeps the
// bubble clear of the open bot rail. Tabs always overlap the bubble's edge. Dragging the pane across the switch keeps the row being read.
import React, { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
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
const frame = () => new Promise(requestAnimationFrame);
const author = canonicalMessageAuthor('bot', 'harbor');
const viewer = canonicalMessageAuthor('user', 'fixture-user');
const REPLY = 'The kitchen light turned on at 6:42, eleven minutes before sunrise, because the hallway sensor fired twice. '
  + 'I moved that rule to run only after 7:00 and left the hallway lamp as it was.\n\n- The hallway sensor now waits thirty seconds\n- The kitchen light follows sunrise again';
const ASKS = ['Why did the kitchen light come on so early this morning?', 'ok', 'Leave the hallway lamp alone, and tell me if the sensor fires twice again tonight.'];

const history: Message[] = Array.from({ length: 12 }, (_, i): Message[] => {
  const at = (s: number) => new Date(Date.UTC(2026, 10, 1, 15, i, s)).toISOString();
  return [
    { id: `ask-${i}`, role: 'user', content: ASKS[i % ASKS.length], timestamp: at(0), animate: false, author: viewer },
    { id: `reply-${i}`, role: 'assistant', content: REPLY, replyToMessageId: `ask-${i}`, timestamp: at(30), animate: false, author },
  ];
}).flat();
const calls: ToolActivityCall[] = ['read', 'bash'].map((name, i) => ({
  id: `pane-call-${i}`, name, status: 'success', durationMs: 900, createdAt: '2026-11-01T15:11:05Z', textOffset: 0,
  args: name === 'bash' ? { command: 'journalctl -u lights --since 06:30' } : { file_path: '/config/automations/kitchen.yaml' }, result: 'done',
} as unknown as ToolActivityCall));

function Fixture({ bot, live, expose }: { bot: string; live: boolean; expose: (el: HTMLDivElement) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = useChatStore(s => s.bots[bot].messages);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: live });
  useLayoutEffect(() => expose(scroll.current!));
  return <div style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={messages} activityForMessage={{ 'ask-11': calls }} selectedBotPendingTurns={live ? new Map([['pane-turn', 'ask-11']]) : new Map()}
    hasMore={false} oldestTimestamp={null} isLoading={live} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={live ? 'ask-11' : null} selectedBot={bot}
    selectedBotAuthor={author} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} />
    <div style={{ height: 120, flexShrink: 0 }} /></div>;
}

/** The conversation in a pane of `width`, last reply streaming when `live`. */
export async function mountPane(width: number, live = false) {
  const bot = `pane-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto 0 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const store = useChatStore.getState();
  store.setMessages(bot, live ? history.slice(0, -1) : history);
  if (live) store.setPartialResponse(bot, 'ask-11', REPLY);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let pane!: HTMLDivElement;
  flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
    <Fixture bot={bot} live={live} expose={el => { pane = el; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
  for (let i = 0; i < 40; i++) await frame();
  return { host, pane, unmount: () => {
    flushSync(() => root.unmount()); client.clear(); host.remove();
    useChatStore.setState(s => { const next = { ...s.bots }; delete next[bot]; return { bots: next }; });
  } };
}

/** Space beside each side's bubble that isn't the bubble: the avatar column. */
function layout(pane: HTMLElement) {
  const box = (el: Element) => el.getBoundingClientRect();
  const lane = box(pane.querySelector('[data-chat-natural-content]')!);
  const rows = [...pane.querySelectorAll<HTMLElement>('[data-bubble-fill]')];
  const replies = [...pane.querySelectorAll<HTMLElement>('[data-assistant-turn]')];
  const tabs = [...pane.querySelectorAll<HTMLElement>('.chat-author-tab')];
  return {
    user: rows.map(el => Math.round(lane.right - box(el).right)),
    bot: replies.map(el => Math.round(box(el.querySelector('p') ?? el).left - lane.left)),
    userTabOverlap: rows.map(el => Math.round(box(el.previousElementSibling!).bottom - box(el).top)),
    textClear: rows.every(el => box(el.previousElementSibling!).bottom <= box(el.querySelector('p') ?? el.lastElementChild!).top + 2),
    // One avatar a message, beside its name or in the column, never both or neither.
    oneAvatar: tabs.every(tab => {
      const row = tab.closest<HTMLElement>('.group')!;
      return [...row.querySelectorAll<HTMLElement>('[title], span, div')].filter(el => /\bw-9 h-9\b/.test(el.className) && el.offsetHeight > 0).length === 1;
    }),
    overflow: pane.scrollWidth > pane.clientWidth,
  };
}

/** Marks the row at the reading line now; the call returned says how far it is from that line. */
function readingDrift(pane: HTMLElement): () => number {
  const top = pane.getBoundingClientRect().top + 100;
  const row = [...pane.querySelectorAll<HTMLElement>('[data-msg-id]')].find(el => el.getBoundingClientRect().bottom > top)!;
  const id = row.dataset.msgId!;
  return () => {
    const now = pane.querySelector<HTMLElement>(`[data-msg-id="${id}"]`)?.getBoundingClientRect();
    // Off screen altogether is a lost place.
    return !now ? Infinity : now.top > top ? now.top - top : now.bottom < top ? top - now.bottom : 0;
  };
}

const overlaps = (all: number[]) => all.every(px => px >= 2 && px <= 10);

export async function verifyNarrowPane() {
  const phone = !matchMedia('(min-width: 48rem)').matches;
  const results = [];
  for (const live of [false, true]) {
    const wide = await mountPane(900, live);
    const wideLayout = layout(wide.pane);
    // Read in the middle, then drag the divider across the switch and back.
    let drift = 0;
    if (!live) {
      wide.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }));
      wide.pane.scrollTop = wide.pane.scrollHeight / 2;
      for (let i = 0; i < 30; i++) await frame();
      const moved = readingDrift(wide.pane);
      for (const width of [800, 700, 660, 630, 560, 440, 560, 630, 660, 700, 800, 900]) {
        wide.host.style.width = `${width}px`;
        for (let i = 0; i < 12; i++) await frame();
        drift = Math.max(drift, moved());
      }
    }
    wide.unmount();
    const narrow = await mountPane(440, live);
    const narrowLayout = layout(narrow.pane);
    // With the bot rail open down its right side, no bubble runs under it. On a
    // phone the bubbles keep their full width under it. Opening or closing the
    // rail keeps the row being read.
    const bubbles = () => [...narrow.pane.querySelectorAll('[data-bubble-fill], [data-assistant-turn]')].map(el => el.getBoundingClientRect().right);
    // The page around this pane may have its own rail open: start from a closed one.
    narrow.host.style.setProperty('--app-bot-rail-width', '0px');
    for (let i = 0; i < 12; i++) await frame();
    const before = Math.max(...bubbles());
    let reading = () => 0;
    if (!live) {
      narrow.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }));
      narrow.pane.scrollTop = narrow.pane.scrollHeight / 2;
      for (let i = 0; i < 30; i++) await frame();
      reading = readingDrift(narrow.pane);
    }
    let railDrift = 0;
    const rail = async (width: string) => {
      narrow.host.style.setProperty('--app-bot-rail-width', width);
      for (let i = 0; i < 12; i++) await frame();
      railDrift = Math.max(railDrift, reading());
      return Math.max(...bubbles());
    };
    const open = await rail('45px');
    const railHandled = (phone ? open === before : open <= 440 - 45) && await rail('0px') === before;
    narrow.unmount();
    const checks = {
      narrowUserColumnOnPhoneOnly: narrowLayout.user.every(gap => phone ? gap >= 40 : gap <= 1),
      narrowHasNoBotColumn: narrowLayout.bot.every(gap => gap < 30),
      userTabOverlapsBubble: overlaps(narrowLayout.userTabOverlap) && overlaps(wideLayout.userTabOverlap),
      userTabClearOfText: narrowLayout.textClear && wideLayout.textClear,
      wideKeepsColumns: wideLayout.user.every(gap => gap >= 40) && wideLayout.bot.every(gap => gap >= 50),
      oneAvatarEach: narrowLayout.oneAvatar && wideLayout.oneAvatar,
      nothingOverflows: !narrowLayout.overflow && !wideLayout.overflow,
      readingPlaceKept: drift <= 60 && railDrift <= 60,
      openRailHandled: railHandled,
    };
    results.push({ live, ok: Object.values(checks).every(Boolean), checks, drift, railDrift, narrow: narrowLayout, wide: wideLayout });
  }
  return { ok: results.every(r => r.ok), results };
}
