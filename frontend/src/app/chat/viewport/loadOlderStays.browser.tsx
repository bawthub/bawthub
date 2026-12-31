// TASK-4734 regression: "Load older messages" keeps the message you were reading
// where it is. On a phone the tap comes right after a swipe, and position holding
// used to wait out the swipe's momentum: the older page showed instead, and the
// message was pushed off the screen.
// Run: node scripts/browser-checks/run.mjs load-older-stays
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageList from '../MessageList';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import { HISTORY_PAGE_SIZE } from '../history/constants';
import { useChatScrollLock } from './useChatScrollLock';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

type Finger = (points: [number, number][]) => Promise<void>;
const finger: Finger = points => (window as unknown as { __finger: Finger }).__finger(points);
const noop = () => {};
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** After the frame is painted, so only what a person sees is sampled. */
const painted = () => new Promise<void>(resolve => requestAnimationFrame(() => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => resolve();
  channel.port2.postMessage(null);
}));
const author = canonicalMessageAuthor('bot', 'older-fixture');
const PAGES = 2;
const LOAD_MS = 150;
const START = PAGES * HISTORY_PAGE_SIZE;

/** `lines` paragraphs a message; row 0 is the oldest of the whole conversation. */
const conversation = (lines: number, length = START + 20): Message[] => Array.from({ length }, (_, i) => ({
  id: `older-${i}`, role: i % 2 ? 'assistant' : 'user', animate: false,
  content: Array.from({ length: lines }, (_, line) => `Message ${i}, part ${line}. ${'Some words to read. '.repeat(3 + (i % 3))}`).join('\n\n'),
  timestamp: new Date(Date.UTC(2026, 10, 1, 15, i)).toISOString(),
  ...(i % 2 ? { author, replyToMessageId: `older-${i - 1}` } : {}),
}));

function Fixture({ bot, all, expose }: { bot: string; all: Message[]; expose: (el: HTMLDivElement) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = useChatStore(s => s.bots[bot].messages);
  const [loading, setLoading] = useState(false);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: false });
  useLayoutEffect(() => expose(scroll.current!));
  const loadOlder = useCallback(async () => {
    setLoading(true);
    await wait(LOAD_MS);
    const loaded = useChatStore.getState().getBotState(bot).messages;
    const from = all.length - loaded.length;
    useChatStore.getState().setMessages(bot, [...all.slice(Math.max(0, from - HISTORY_PAGE_SIZE), from), ...loaded]);
    setLoading(false);
  }, [all, bot]);
  return <div style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={messages} activityForMessage={{}} selectedBotPendingTurns={new Map()}
    hasMore={messages.length < all.length} oldestTimestamp={null} isLoading={false} isLoadingHistory={false}
    isLoadingOlder={loading} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={null} selectedBot={bot}
    selectedBotAuthor={author} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={loadOlder} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} /></div>;
}

/**
 * Counts what the app scrolls `pane` by, apart from the reader. A swipe's momentum
 * is the browser's and has no fixed length: on a busy machine it has carried 100 px.
 */
function watchAppScrolls(pane: HTMLElement) {
  const native = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
  const read = (): number => native.get!.call(pane);
  let total = 0;
  const counted = (scroll: () => void) => { const was = read(); scroll(); total += read() - was; };
  Object.defineProperty(pane, 'scrollTop', { configurable: true, get: read, set: (top: number) => counted(() => native.set!.call(pane, top)) });
  pane.scrollTo = (...args: unknown[]) => counted(() => Reflect.apply(Element.prototype.scrollTo, pane, args));
  return { total: () => total, asReader: (by: number) => native.set!.call(pane, read() + by) };
}

type Input = 'rested' | 'straight after scrolling' | 'still scrolling when it lands';

async function verify(lines: number, input: Input) {
  const phone = matchMedia('(pointer: coarse)').matches;
  const bot = `older-fixture-${crypto.randomUUID()}`;
  // The long conversation's pages start with a reply whose prompt is on the older page.
  const all = conversation(lines).slice(lines > 1 ? 1 : 0);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  useChatStore.getState().setMessages(bot, all.slice(-20));
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let pane!: HTMLDivElement;
  try {
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <Fixture bot={bot} all={all} expose={el => { pane = el; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    for (let i = 0; i < 20; i++) await painted();
    const appScrolls = watchAppScrolls(pane);
    const x = Math.round(innerWidth / 2);
    const swipe = (by: number) => finger(Array.from({ length: 12 }, (_, i) => [x, 300 + Math.round((by * i) / 11)] as [number, number]));
    const wheel = (by: number) => {
      pane.dispatchEvent(new WheelEvent('wheel', { deltaY: by, bubbles: true }));
      appScrolls.asReader(by);
    };
    const toTop = async () => {
      for (let i = 0; i < 60 && pane.scrollTop > 0; i++) {
        if (phone) await swipe(400); else wheel(-600);
        await painted();
      }
    };
    const steps: { page: number; tap?: string[]; worst: number; settled: number | null; tops: (number | null)[] }[] = [];
    for (let page = 1; page <= PAGES; page++) {
      await toTop();
      if (input === 'rested') await wait(1700);
      const oldest = useChatStore.getState().getBotState(bot).messages[0]!.id!;
      const top = () => host.querySelector(`[data-msg-id="${oldest}"]`)?.getBoundingClientRect().top ?? null;
      // While the reader scrolls, where the row would be without their own scrolling.
      const place = () => {
        const y = top();
        return y === null || input !== 'still scrolling when it lands' ? y : y + pane.scrollTop - appScrolls.total();
      };
      const button = [...host.querySelectorAll('button')].find(el => el.textContent?.includes('Load older'))!;
      const box = button.getBoundingClientRect();
      const count = () => useChatStore.getState().getBotState(bot).messages.length;
      const had = count();
      let from = place()!;
      // If the page never loads (seen twice, cause unknown): what the tap reached, and the button's top then.
      const tap = [`${Math.round(box.top)}`];
      const tapped = new AbortController();
      for (const type of ['touchstart', 'touchend', 'touchcancel', 'contextmenu', 'click']) window.addEventListener(type, event => {
        if (tap.length < 6) tap.push(`${type} ${(event.target as Element).tagName} ${Math.round(button.getBoundingClientRect().top)}`);
      }, { capture: true, signal: tapped.signal });
      if (phone) await finger([[Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)]]);
      else button.click();
      const tops: (number | null)[] = [];
      if (input === 'still scrolling when it lands') {
        // Reading on, away from the top, while the page is on its way.
        for (let i = 0; i < 40 && count() === had; i++) {
          if (phone) await swipe(-30); else wheel(20);
          await painted();
          if (count() === had) from = place()!;
        }
      }
      const until = performance.now() + 1800;
      while (performance.now() < until) { await painted(); if (count() > had) tops.push(place()); }
      tapped.abort();
      const settled = tops.at(-1) ?? null;
      const worst = Math.max(...tops.map(y => (y === null ? Infinity : Math.abs(y - from))));
      steps.push({ page, ...(count() > had ? {} : { tap }), worst, settled, tops: [from, ...tops.filter((y, i) => y !== tops[i - 1]).slice(0, 6)] });
      if (!(count() > had) || worst > 1) break;
    }
    return { name: `${lines > 1 ? 'long' : 'short'} messages, ${input}`,
      ok: steps.length === PAGES && steps.every(step => step.worst <= 1 && step.tops.length > 1), detail: steps };
  } finally {
    flushSync(() => root.unmount());
    host.remove();
    // Only the isolated test bucket; never touch a real bot's messages.
    useChatStore.setState(state => { const bots = { ...state.bots }; delete bots[bot]; return { bots }; });
  }
}

/**
 * TASK-4762 regression: after reading back through a long chat, leaving it and
 * opening it again, scrolling up moves the page only by what was scrolled. Rows
 * above the view used to get their real height mid-scroll, after a guess. Opening
 * measures both ends, so the chat must be long enough to have a middle.
 */
async function verifyReopened() {
  const phone = matchMedia('(pointer: coarse)').matches;
  const bot = `older-fixture-${crypto.randomUUID()}`;
  const all = conversation(3, 90);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  useChatStore.getState().setMessages(bot, all);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  let pane!: HTMLDivElement;
  const open = async () => {
    const root = createRoot(host);
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <Fixture bot={bot} all={all} expose={el => { pane = el; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    for (let i = 0; i < 30; i++) await painted();
    return root;
  };
  /** Where each mounted row sits in the page, whatever the scroll position. */
  const places = () => new Map([...host.querySelectorAll<HTMLElement>('[data-msg-id]')].map(el =>
    [el.dataset.msgId!, el.getBoundingClientRect().top + pane.scrollTop] as const));
  const up = async () => {
    if (phone) await finger(Array.from({ length: 12 }, (_, i) => [Math.round(innerWidth / 2), 300 + i * 25] as [number, number]));
    else { pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -250, bubbles: true })); pane.scrollTop -= 250; }
    for (let i = 0; i < 3; i++) await painted();
  };
  let root = await open();
  try {
    for (let i = 0; i < 200 && pane.scrollTop > 0; i++) await up();
    flushSync(() => root.unmount());
    root = await open();
    const moved: [string, number][] = [];
    let steps = 0;
    for (; steps < 200 && pane.scrollTop > 0; steps++) {
      const before = places();
      await up();
      for (const [id, top] of places()) {
        const was = before.get(id);
        if (was !== undefined && Math.abs(top - was) > 1) moved.push([id, Math.round(top - was)]);
      }
    }
    return { name: 'scrolling back in a reopened chat',
      ok: steps > 5 && pane.scrollTop <= 0 && moved.length === 0, detail: { steps, moved: moved.slice(0, 8) } };
  } finally {
    flushSync(() => root.unmount());
    host.remove();
    useChatStore.setState(state => { const bots = { ...state.bots }; delete bots[bot]; return { bots }; });
  }
}

export async function verifyLoadOlderStays() {
  const results = [];
  for (const lines of [1, 12]) {
    for (const input of ['rested', 'straight after scrolling', 'still scrolling when it lands'] as const) results.push(await verify(lines, input));
  }
  results.push(await verifyReopened());
  return results;
}
