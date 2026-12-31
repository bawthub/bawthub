// TASK-3895: opening a chat draws only the tool cards in view; the rest are
// boxes of the right height that fill in while the pane is idle. The reader must
// never see a box, and nothing on screen may move when boxes become cards.
// Run: node scripts/browser-checks/run.mjs deferred-tool-cards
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

const TURNS = 8;
const CARDS = 14;
const noop = () => {};
const none = new Map();
const frame = () => new Promise(requestAnimationFrame);
const author = canonicalMessageAuthor('bot', 'deferred-fixture');

function fixture(bot: string) {
  const messages: Message[] = [];
  const activity: Record<string, ToolActivityCall[]> = {};
  for (let turn = 0; turn < TURNS; turn++) {
    const timestamp = `2026-11-01T15:${String(turn).padStart(2, '0')}:00Z`;
    const id = `${bot}-u${turn}`;
    messages.push({ id, role: 'user', content: `Question ${turn}`, timestamp, animate: false },
      { id: `${bot}-a${turn}`, role: 'assistant', content: `Before the tools.\n\n${'After the tools. '.repeat(20)}`, replyToMessageId: id, timestamp, animate: false, author });
    activity[id] = Array.from({ length: CARDS }, (_, i) => ({
      key: `${id}-c${i}`, toolUseId: `${id}-c${i}`, turnId: `${id}-turn`, messageId: id, createdAt: timestamp, index: i + 1, iteration: 1,
      name: ['Bash', 'Bash', 'Read', 'Write', 'Grep'][i % 5]!, arguments: { command: `echo ${i} needle-${turn}-${i}-end`, file_path: `/sample/file${i}.ts`, content: 'line\n'.repeat(i), pattern: 'x' },
      result: 'Synthetic output line\n'.repeat(i), isError: i === 9, status: 'completed', textOffset: 19,
    }));
  }
  return { messages, activity };
}

type Data = ReturnType<typeof fixture>;
function Pane({ bot, data, expose }: { bot: string; data: Data; expose: (el: HTMLDivElement) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: false });
  useLayoutEffect(() => expose(scroll.current!));
  return <div className="chat-history-pane" style={{ height: 700, display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={data.messages} activityForMessage={data.activity} selectedBotPendingTurns={none}
    hasMore={false} oldestTimestamp={null} isLoading={false} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={null} selectedBot={bot} selectedBotAuthor={author} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} /></div>;
}

async function verify(width: number) {
  const bot = `deferred-fixture-${crypto.randomUUID()}`;
  const data = fixture(bot);
  useChatStore.getState().setMessages(bot, data.messages);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  let el!: HTMLDivElement;
  const open = () => {
    const root = createRoot(host);
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <Pane bot={bot} data={data} expose={v => { el = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    return root;
  };
  const boxes = () => [...el.querySelectorAll<HTMLElement>('[data-tool-card-box]')];
  const sample = () => {
    const view = el.getBoundingClientRect();
    return { boxes: boxes().length, height: el.scrollHeight, gap: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
      seen: boxes().filter(box => { const r = box.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom; }).length };
  };
  const untilFilled = async (each: () => void) => {
    // A busy machine fills slowly; only a fill that has stopped is a failure.
    let drewAt = performance.now();
    let left = boxes().length;
    let empty = 0;
    while (performance.now() - drewAt < 15_000 && empty < 20) {
      await frame(); each();
      const now = boxes().length;
      if (now !== left) { left = now; drewAt = performance.now(); }
      empty = now ? 0 : empty + 1;
    }
  };

  // First open: heights unknown, so the pane may grow, but only above the view.
  let root = open();
  const first: ReturnType<typeof sample>[] = [];
  await untilFilled(() => first.push(sample()));
  const cards = el.querySelectorAll('.tool-card').length;
  const settled = el.scrollHeight;
  flushSync(() => root.unmount());

  // Reopened and left alone.
  root = open();
  const again: ReturnType<typeof sample>[] = [];
  await untilFilled(() => again.push(sample()));
  flushSync(() => root.unmount());

  // Reopened and scrolled up at once, then held still while the rest fills in.
  root = open();
  for (let i = 0; i < 3; i++) await frame();
  const scrolling: ReturnType<typeof sample>[] = [];
  for (let i = 0; i < 6; i++) {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true }));
    el.scrollTop -= 300;
    await frame(); await frame();
    scrolling.push(sample());
  }
  // One jump far past the drawn margin.
  el.dispatchEvent(new WheelEvent('wheel', { deltaY: -2500, bubbles: true }));
  el.scrollTop -= 2500;
  await frame(); await frame();
  scrolling.push(sample());
  const view = el.getBoundingClientRect();
  const watched = [...el.querySelectorAll<HTMLElement>('.tool-card')].find(card => card.getBoundingClientRect().top > view.top)!;
  const top = () => Math.round(watched.getBoundingClientRect().top);
  const heldAt = top();
  const waiting = boxes().length;
  const tops = new Set<number>();
  await untilFilled(() => { tops.add(top()); scrolling.push(sample()); });
  flushSync(() => root.unmount());

  // Find opened from a menu or a phone sends no key: the text must already be there.
  root = open();
  // The pane is still following its bottom: Find must hold there too (TASK-3903).
  await new Promise(resolve => setTimeout(resolve, 350));
  const boxesAtFind = boxes().length;
  const target = boxes().find(box => box.textContent!.includes('needle-'));
  const needle = target?.textContent!.match(/needle-\d+-\d+-end/)?.[0] ?? 'no box has text';
  getSelection()?.removeAllRanges();
  const found = (window as unknown as { find: (text: string) => boolean }).find(needle);
  // window.find() selects the match but, unlike the browser's Find, does not scroll.
  getSelection()?.anchorNode?.parentElement?.scrollIntoView({ block: 'center' });
  for (let i = 0; i < 4; i++) await frame();
  const findView = el.getBoundingClientRect();
  const foundCard = [...el.querySelectorAll<HTMLElement>('.tool-card')].find(card => card.textContent!.includes(needle));
  const foundAt = foundCard?.getBoundingClientRect();
  const findDraws = found && !!foundAt && foundAt.bottom > findView.top && foundAt.top < findView.bottom;
  getSelection()?.removeAllRanges();
  flushSync(() => root.unmount());
  client.clear(); host.remove();
  useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; });

  const checks = {
    // A reply mounts whole; the point is that its cards do not.
    mostlyBoxesAtFirst: again[0]!.boxes > cards / 2,
    everyCardDrawnInTheEnd: cards === TURNS * CARDS && first.at(-1)!.boxes === 0 && again.at(-1)!.boxes === 0 && scrolling.at(-1)!.boxes === 0,
    noBoxSeen: [...first, ...again, ...scrolling].every(s => s.seen === 0),
    bottomHeld: [...first, ...again].every(s => Math.abs(s.gap) <= 1),
    heightRightFromFirstFrame: again.every(s => Math.abs(s.height - settled) <= 1),
    findReachesWaitingCard: boxesAtFind > 0 && findDraws,
    readerHeldWhileFilling: waiting > 0 && [...tops].every(t => Math.abs(t - heldAt) <= 1),
  };
  return { width, ok: Object.values(checks).every(Boolean), checks, cards, settled, waiting, boxesAtFind, needle, found, heldAt, tops: [...tops],
    first: [first[0], first.at(-1)], again: [...new Set(again.map(s => `${s.boxes}/${s.height}/${s.gap}/${s.seen}`))], scrolling: scrolling.slice(0, 9) };
}

export async function verifyDeferredToolCards() {
  const results = [];
  for (const width of [390, 1440]) results.push(await verify(width));
  return { ok: results.every(r => r.ok), results };
}
