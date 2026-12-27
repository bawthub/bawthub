// TASK-4269 regression: messages queued behind a running turn never take the
// page away from the reader. They arrive, one is cancelled, the reply keeps
// growing, the turn ends and the next one starts, all through the real event
// handlers. A following reader keeps the end of the running reply in view; a
// reader who scrolled away keeps the line they were reading in place.
// TASK-4268: they wait folded to one line. A tap opens one with its top edge
// held, a second tap folds it, and nothing else opens or folds one.
// TASK-4423: a send that failed no longer waits. At the bottom its whole Retry
// shows and works on the first tap; a reader further up isn't moved.
// Run: node scripts/browser-checks/run.mjs queued-rows-stay
import React, { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageList from '../MessageList';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import { handleTurnStart } from '../commitServerOriginatedTurn';
import { handleTurnComplete } from '../useUnifiedEventStream';
import { handleInterBotDelivery } from '../unifiedInterBotDeliveryHandler';
import type { InterBotDeliveryEvent, TurnCompleteEvent, TurnStartEvent } from '../unifiedEventTypes';
import { useLiveTurnMessages } from '../turns/liveTurns';
import { useTurnActive } from '../turns/useTurnActive';
import { useStreamingBottomPin } from '../useStreamingBottomPin';
import { useOrdinaryQueuedDeliveries } from '../turns/ordinaryQueuedDeliveries';
import { useQueuedFolds } from '../turns/queuedRuns';
import { useStartingOrdinaryTurns } from '../turns/startingQueuedTurns';
import { registerSendAnyway } from '../stream/sendAnyway';
import ChatNavigatorBar from './ChatNavigatorBar';
import { useBottomStack } from './useBottomStack';
import { useChatScrollLock } from './useChatScrollLock';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

const noop = () => {};
const frame = () => new Promise(requestAnimationFrame);
const START = Date.parse('2026-11-01T15:00:00Z') / 1000;
const sender = { entity_type: 'bot', entity_id: 'sender-fixture', display_name: 'Sender', color: 'violet', status: 'canonical' };
const lines = (label: string, from: number, to: number) => Array.from({ length: to - from }, (_, i) => `${label} line ${from + i}.`).join('\n\n');
const history: Message[] = Array.from({ length: 12 }, (_, i) => ({ id: `queued-history-${i}`, role: i % 2 ? 'assistant' : 'user',
  content: `Earlier row ${i}.\n\n${'Existing content. '.repeat(16)}`, timestamp: START - 600 + i, animate: false }));

type Api = { container: HTMLDivElement; controller: ReturnType<typeof useChatScrollLock> };
function Fixture({ bot, dock, expose }: { bot: string; dock: boolean; expose: (api: Api) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  useBottomStack(stack);
  const messages = useChatStore(s => s.bots[bot].messages);
  const chatStream = useChatStream();
  const pending = useLiveTurnMessages(bot, null);
  const live = useTurnActive(bot, false);
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: live });
  useStreamingBottomPin(live, controller.pinIfFollowing);
  useLayoutEffect(() => expose({ container: scroll.current!, controller }));
  return <div className="chat-history-pane" style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={messages} activityForMessage={{}} selectedBotPendingTurns={pending}
    hasMore={false} oldestTimestamp={null} isLoading={live} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={null} selectedBot={bot}
    selectedBotAuthor={canonicalMessageAuthor('bot', bot)} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} />
    {/* The real bar, where the composer puts it: its room under the last message comes and goes. */}
    <div ref={stack} data-chat-bottom-stack style={{ flexShrink: 0 }}><div><div>{dock && !controller.showScrollButton && <div data-changed-files-dock style={{ height: 47 }} />}<ChatNavigatorBar showLatest={controller.showScrollButton} isLocked={controller.isLocked}
      onLatest={noop} navigationEnabled={false} mode="page" onModeChange={noop} canGoPrevious={false} canGoNext={false} onPrevious={noop} onNext={noop}
      seekingDirection={null} scrollContainerRef={scroll} /></div></div><div style={{ height: 120 }} /></div></div>;
}

/** Where each thing sits in the pane, one entry per frame. */
type Sample = { phase: string; order: string; scrollTop: number; height: number; replyEnd: number | null; watched: number | null; mode: string };
type Reader = 'following' | 'folded' | 'opening one' | 'in the reply' | 'in the queue' | 'inside an opened message' | 'reading one below the reply' | 'cancelling the one being read' | 'at the foot of the queue'
  | 'stepping down past the end' | 'nudged, with changed files' | 'at the foot, queue cancelled' | 'at the foot, queue cancelled mid-gesture'
  | 'own send fails' | 'own send fails, at its foot' | 'own send fails, in the reply';

/** What the queue looked like, checked once each. */
type Facts = Record<string, boolean>;

async function replay(reader: Reader, queuedLines: number) {
  const facts: Facts = {};
  // Where two folded messages are already more queue than its share.
  const shortPane = reader === 'stepping down past the end' || reader === 'nudged, with changed files';
  // The other readers check a queue taller than the page: one opened in full.
  const openedInFull = reader !== 'folded' && reader !== 'opening one' && !shortPane;
  const bot = `queued-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  if (shortPane) host.style.bottom = `${window.innerHeight - 420}px`;
  document.body.append(host);
  const id = (name: string) => `${bot}-${name}`;
  /** As the backend delivers it, envelope and all. */
  const sent = (name: string) => `Message from bot 'sender-fixture': ${lines(name, 0, queuedLines)}`;
  const delivery = (name: string, status: InterBotDeliveryEvent['status'], revision: number) => handleInterBotDelivery({
    _type: 'inter_bot_delivery', delivery_id: id(`delivery-${name}`), status, sender_bot_id: 'sender-fixture', target_bot_id: bot, bot_id: bot,
    user_id: 'fixture-user', ordinary_chat: false, attempt_count: 0, revision, ts: START + 10 + revision,
    ...(status === 'QUEUED' ? { wait_reason: { kind: 'turn_running', gate: null },
      held_message: { message_id: id(name), user_id: 'fixture-user', session_id: null, text: sent(name), author: sender } } : {}) });
  const queue = (name: string) => {
    if (openedInFull) useQueuedFolds.getState().setOpen(id(name), true);
    delivery(name, 'QUEUED', 1);
  };
  const row = (name: string) => api.container.querySelector<HTMLElement>(`[data-msg-id="${id(name)}"]`)!;
  const arrow = (name: string) => row(name)?.querySelector<HTMLButtonElement>('[data-queued-fold-button]');
  const folded = (name: string) => arrow(name)?.getAttribute('aria-expanded') === 'false' && arrow(name)!.offsetHeight === 44;
  const startTurn = (name: string, content: string, ts: number) => handleTurnStart({ _type: 'turn_start', turn_id: id(`turn-${name}`),
    trigger_message_id: id(name), assistant_message_id: id(`reply-${name}`), bot_id: bot, user_id: 'fixture-user', role: 'user',
    content, author: sender, session_id: null, ts } as unknown as TurnStartEvent);
  const stream = (name: string, to: number) => useChatStore.getState().setPartialResponse(bot, id(name), lines(`Reply to ${name}`, 0, to));

  useChatStore.getState().setMessages(bot, history);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
    <Fixture bot={bot} dock={reader === 'nudged, with changed files'} expose={v => { api = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
  const settle = async (frames = 20) => { for (let i = 0; i < frames; i++) await frame(); };
  const samples: Sample[] = [];
  const box = () => api.container.getBoundingClientRect();
  /** Every rendered fixture line and its box, found by text: a remounted copy still counts. */
  const textLines = () => {
    const found: { text: string; rect: DOMRect }[] = [];
    const walker = document.createTreeWalker(api.container, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.nodeValue!.matchAll(/(?:Reply to )?(?:running|first|second|third) line \d+\./g)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        found.push({ text: match[0], rect: range.getBoundingClientRect() });
      }
    }
    return found;
  };
  let watching: string | null = null;
  let runningReply = 'running';
  const sample = (phase: string) => {
    const all = textLines();
    const reply = all.filter(line => line.text.startsWith(`Reply to ${runningReply} line`)).at(-1);
    const tapped = watching === 'the opened message' ? arrow('second')?.getBoundingClientRect() : undefined;
    const watched = tapped ? { rect: tapped } : watching ? all.find(line => line.text === watching) : null;
    const order = [...new Set(all.map(line => line.text.replace(/ line .*/, '')))].join(' > ');
    samples.push({ phase, order, scrollTop: Math.round(api.container.scrollTop), height: api.container.scrollHeight, mode: api.controller.snapshotRef.current.mode,
      replyEnd: reply ? Math.round(reply.rect.bottom - box().top) : null,
      watched: watched ? Math.round(watched.rect.top - box().top) : null });
  };
  const phase = async (name: string, change: () => void, frames = 12) => {
    change();
    for (let i = 0; i < frames; i++) { await frame(); sample(name); }
  };
  const grow = async (name: string, reply: string, from: number, to: number) => {
    for (let n = from; n <= to; n++) await phase(name, () => stream(reply, n), 3);
  };
  /** Scroll as a reader does, then watch the first paragraph fully in view. */
  const scrollTo = async (top: number, waitOutGesture = true) => {
    api.container.dispatchEvent(new WheelEvent('wheel', { deltaY: top - api.container.scrollTop, bubbles: true }));
    api.container.scrollTop = top;
    await settle(5);
    if (waitOutGesture) await new Promise(done => setTimeout(done, 500)); // the wheel's own intent window
    watching = textLines().find(line => line.rect.top >= box().top + 4)?.text ?? null;
    if (!watching) throw new Error(`no line to watch: top ${api.container.scrollTop}/${api.container.scrollHeight}, ${api.container.innerText.slice(-300)}`);
  };
  const pane = Math.round(window.innerHeight - 120);
  try {
    await settle();
    startTurn('running', 'Do the long job.', START);
    stream('running', reader === 'cancelling the one being read' ? 2 : 40);
    await settle();
    if (reader === 'cancelling the one being read') {
      // The reply is short enough to start on screen, and grows while they read.
      queue('first'); queue('second');
      await settle();
      await scrollTo(api.container.scrollTop + arrow('first')!.getBoundingClientRect().top - box().top - pane / 2);
      watching = null;
      await grow('growing', 'running', 3, 9);
      watching = 'Reply to running line 8.';
      for (let i = 0; i < 120 && !textLines().some(line => line.text === watching); i++) await frame();
      await settle();
      sample('before cancel');
      await phase('first cancelled', () => delivery('first', 'CANCELLED', 2), 40);
      facts.sawLine = samples.some(s => s.phase === 'before cancel' && s.watched !== null);
      return { samples, pane, facts };
    }
    if (reader.startsWith('own send fails')) {
      // The reader's own message, taller than the queue's share, waits and then fails.
      const text = lines('first', 0, queuedLines);
      const own = (status: InterBotDeliveryEvent['status'], revision: number) => handleInterBotDelivery({
        _type: 'inter_bot_delivery', delivery_id: id('delivery-first'), status, sender_bot_id: 'user', target_bot_id: bot, bot_id: bot,
        user_id: 'fixture-user', user_message_id: id('first'), ordinary_chat: true, attempt_count: revision, revision, ts: START + 10 + revision,
        ...(status === 'QUEUED' ? { wait_reason: { kind: 'turn_running', gate: null } } : { last_error: 'The model could not be reached. '.repeat(4) }) });
      const resent: string[] = [];
      const unregister = registerSendAnyway(bot, noop, (again) => { resent.push(again); });
      try {
        const now = useChatStore.getState().bots[bot]!.messages;
        await phase('own queued', () => {
          useChatStore.getState().setMessages(bot, [...now, { id: id('first'), role: 'user', content: text, timestamp: START + 10, animate: false,
            author: canonicalMessageAuthor('user', 'fixture-user') }]);
          own('QUEUED', 1);
        }, 90); // its Cancel row shows after a second
        if (reader.endsWith('at its foot')) await scrollTo(api.container.scrollHeight);
        if (reader.endsWith('in the reply')) await scrollTo(api.container.scrollTop - 400);
        else watching = null;
        await phase('own failed', () => own('FAILED', 2), 40);
        await phase('turn ended', () => handleTurnComplete({ _type: 'turn_complete', turn_id: id('turn-running'), assistant_message_id: id('reply-running'),
          bot_id: bot, user_id: 'fixture-user', session_id: null, status: 'completed', response_text: lines('Reply to running', 0, 40), ts: START + 60 } as TurnCompleteEvent), 20);
        const retry = [...api.container.querySelectorAll<HTMLButtonElement>('[role=alert] button')].find(button => button.textContent === 'Retry');
        facts.offersRetry = !!retry;
        if (retry && !reader.endsWith('in the reply')) {
          const { left, width, top, bottom } = retry.getBoundingClientRect();
          facts.wholeRetryInView = top >= box().top && bottom <= box().bottom
            && [top + 2, bottom - 2].every(y => document.elementFromPoint(left + width / 2, y) === retry);
          facts.following = api.controller.snapshotRef.current.mode === 'following';
          retry.click();
          await settle();
          facts.retrySends = resent.length === 1 && resent[0] === text && !row('first');
        }
      } finally { unregister(); }
      return { samples, pane, facts };
    }
    if (reader === 'in the reply') await scrollTo(api.container.scrollTop - 400);
    await phase('first queued', () => queue('first'));
    await grow('growing', 'running', 41, 46);
    if (shortPane) await phase('second queued', () => queue('second'));
    if (reader === 'nudged, with changed files') {
      // The bar takes the dock's place and its room: down again is where they were.
      const rest = api.container.scrollTop;
      const mode = () => api.controller.snapshotRef.current.mode;
      await scrollTo(rest - 20, false);
      facts.locksGoingUp = mode() === 'locked';
      await scrollTo(rest);
      facts.followsBackDown = mode() === 'following' && Math.abs(api.container.scrollTop - rest) <= 1;
      return { samples, pane, facts };
    }
    if (reader === 'stepping down past the end') {
      // Small steps down through the followed end to the very bottom, and on.
      await scrollTo(api.container.scrollTop - 150);
      watching = null;
      const heights = new Set<number>();
      let bar = true, flips = 0, thrownBack = 0;
      for (let i = 0; i < 50; i++) {
        api.container.dispatchEvent(new WheelEvent('wheel', { deltaY: 9, bubbles: true }));
        api.container.scrollTop += 9;
        const reached = api.container.scrollTop;
        for (let n = 0; n < 3; n++) {
          await frame();
          sample('stepping down');
          const shown = !!host.querySelector('[data-chat-navigator]');
          if (shown !== bar) { bar = shown; flips++; }
        }
        if (api.container.scrollTop < reached - 1) thrownBack++;
        if (bar) heights.add(api.container.scrollHeight);
      }
      facts.neverThrownBack = thrownBack === 0;
      facts.barSettles = bar && flips === 2;
      facts.pageKeepsItsHeight = heights.size === 1;
      return { samples, pane, facts };
    }
    if (reader.startsWith('at the foot, queue cancelled')) {
      // The only queued message goes: the page shrinks and the browser clamps the view.
      await scrollTo(api.container.scrollHeight, !reader.endsWith('mid-gesture'));
      await phase('first cancelled', () => delivery('first', 'CANCELLED', 2), 40);
      await grow('last growing', 'running', 47, 58);
      return { samples, pane, facts };
    }
    await phase('second queued', () => queue('second'));
    await phase('third queued', () => queue('third'));
    if (reader === 'in the queue') {
      await scrollTo(api.container.scrollTop + row('second').getBoundingClientRect().top - box().top + 30);
    }
    if (reader === 'inside an opened message') {
      // Past its arrow, with nothing else on screen.
      await scrollTo(api.container.scrollTop + row('second').getBoundingClientRect().top - box().top + 300);
    }
    if (reader === 'reading one below the reply') {
      // The end of the reply is still in view above it.
      await scrollTo(api.container.scrollTop + row('first').getBoundingClientRect().top - box().top - pane / 2);
      facts.replyInView = watching!.startsWith('Reply to running');
      watching = 'first line 1.';
    }
    if (!openedInFull) {
      facts.oneLineEach = ['first', 'second', 'third'].every(folded);
      facts.startsWithTheMessage = ['first', 'second', 'third'].every(name => arrow(name)!.innerText.startsWith(`${name} line 0.`));
      const labels = [...api.container.querySelectorAll('[data-held-sends] [role=status]')].map(label => label.textContent);
      facts.oneLabel = labels.length === 1 && labels[0]!.startsWith('3 queued · sends when');
      facts.noTimes = !api.container.querySelector('[data-held-sends] [title="Copy message"]');
    }
    if (reader === 'opening one') {
      const top = arrow('second')!.getBoundingClientRect().top;
      const still = () => Math.abs(arrow('second')!.getBoundingClientRect().top - top) <= 1;
      const tap = async () => { arrow('second')!.click(); await frame(); const first = still(); await settle(); return first && still(); };
      const opened = await tap();
      facts.opens = !folded('second') && row('second').innerText.includes(`second line ${queuedLines - 1}.`) && folded('first') && folded('third');
      facts.topHoldsOpening = opened;
      facts.topHoldsFolding = await tap() && folded('second');
      facts.followsAgain = api.controller.snapshotRef.current.mode === 'following';
      facts.topHoldsReopening = await tap();
      watching = 'the opened message';
    }
    if (reader === 'at the foot of the queue') await scrollTo(api.container.scrollHeight);
    await grow('growing with three queued', 'running', 47, 56);
    await phase('third cancelled', () => delivery('third', 'CANCELLED', 2));
    await phase('turn ended', () => handleTurnComplete({ _type: 'turn_complete', turn_id: id('turn-running'), assistant_message_id: id('reply-running'),
      bot_id: bot, user_id: 'fixture-user', session_id: null, status: 'completed', response_text: lines('Reply to running', 0, 56), ts: START + 60 } as TurnCompleteEvent), 20);
    await phase('next handed over', () => delivery('first', 'DISPATCHING', 2));
    await phase('next started', () => startTurn('first', sent('first'), START + 61));
    runningReply = 'first';
    if (!openedInFull) facts.stillFolded = folded('first') && !!row('first').querySelector('[title="Copy message"]');
    await grow('next growing', 'first', 1, 12);
    // The queue drains: the last one starts, and the foot is the reply again.
    await phase('second turn ended', () => handleTurnComplete({ _type: 'turn_complete', turn_id: id('turn-first'), assistant_message_id: id('reply-first'),
      bot_id: bot, user_id: 'fixture-user', session_id: null, status: 'completed', response_text: lines('Reply to first', 0, 12), ts: START + 90 } as TurnCompleteEvent), 20);
    await phase('last handed over', () => delivery('second', 'DISPATCHING', 2));
    await phase('last started', () => startTurn('second', sent('second'), START + 91));
    runningReply = 'second';
    if (!openedInFull) facts.staysAsLeft = folded('second') === (reader === 'folded') && !!arrow('second');
    await grow('last growing', 'second', 1, 12);
  } finally {
    flushSync(() => root.unmount()); client.clear(); host.remove();
    for (const name of ['first', 'second', 'third']) {
      useOrdinaryQueuedDeliveries.getState().retire(id(name), id(`delivery-${name}`));
      useStartingOrdinaryTurns.getState().end(id(name), id(`delivery-${name}`));
    }
    useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; const activeTurnsByBot = { ...s.activeTurnsByBot }; delete activeTurnsByBot[bot]; return { bots, activeTurnsByBot }; });
  }
  return { samples, pane, facts };
}

const changes = (samples: Sample[]) => samples.filter((x, i) => i === 0 || JSON.stringify(x) !== JSON.stringify(samples[i - 1]))
  .map(x => `${x.phase}|${x.mode}|top ${x.scrollTop}/${x.height}|reply ${x.replyEnd}|watch ${x.watched}|${x.order}`);

export async function verifyQueuedRowsStay() {
  const results = [];
  // A short queue has no foot to park at: its bottom is where following rests.
  const cases: [Reader, number][] = [['stepping down past the end', 30], ['nudged, with changed files', 30], ['folded', 30], ['opening one', 30], ['following', 2], ['following', 30], ['in the reply', 30], ['in the queue', 30], ['inside an opened message', 60], ['reading one below the reply', 30], ['cancelling the one being read', 30], ['at the foot of the queue', 30],
    ['at the foot, queue cancelled', 30], ['at the foot, queue cancelled mid-gesture', 30],
    ['own send fails', 8], ['own send fails, at its foot', 8], ['own send fails, in the reply', 8]];
  for (const [reader, queuedLines] of cases) {
    const { samples, pane, facts } = await replay(reader, queuedLines);
    // A new reply takes a moment to paint its first line; from then on it stays in view.
    const growing = samples.filter(s => s.phase.includes('growing') && s.replyEnd !== null);
    const grew = ['growing', 'next growing', 'last growing'].every(name => growing.some(s => s.phase === name));
    // Once a tall queue fills its share of the pane, only the reply's own growth moves the page.
    const firstGrowth = samples.findIndex(s => s.phase === 'growing');
    const settled = queuedLines < 30 || reader === 'folded' || samples.every((s, i) => i <= firstGrowth || s.phase.includes('growing') || samples[i - 1]!.replyEnd === null
      || s.replyEnd !== null && Math.abs(s.replyEnd - samples[i - 1]!.replyEnd!) <= 1);
    const inOrder = samples.every(s => !/second.*Reply to first/.test(s.order));
    const watched = samples.map(s => s.watched).filter((_, i) => i >= samples.findIndex(s => s.watched !== null));
    const checks: Record<string, boolean> = reader === 'stepping down past the end' || reader === 'nudged, with changed files'
      || reader === 'own send fails' || reader === 'own send fails, at its foot' ? {}
      : reader.startsWith('at the foot, queue cancelled')
      ? { resumesWhenDrained: growing.filter(s => s.phase === 'last growing').every(s => s.mode === 'following' && s.replyEnd! <= pane) }
      : reader === 'at the foot of the queue'
      ? { resumesWhenDrained: growing.filter(s => s.phase === 'last growing').every(s => s.mode === 'following' && s.replyEnd! <= pane),
        lineHoldsStill: watched.filter(top => top !== null).every(top => Math.abs(top! - watched[0]!) <= 1) }
      : reader === 'following' || reader === 'folded'
      ? { replyEndInView: grew && growing.every(s => s.replyEnd! > 0 && s.replyEnd! <= pane), onlyGrowthMoves: settled, stillFollowing: samples.every(s => s.mode === 'following') }
      : { lineHoldsStill: watched.every(top => top !== null && Math.abs(top - watched[0]!) <= 1), stillLocked: samples.at(-1)!.mode === 'locked' };
    checks.rowsInOrder = inOrder;
    Object.assign(checks, facts);
    results.push({ name: `${reader}, ${queuedLines}-line messages`, ok: Object.values(checks).every(Boolean), checks, series: changes(samples) });
  }
  return { width: window.innerWidth, ok: results.every(r => r.ok), results };
}
