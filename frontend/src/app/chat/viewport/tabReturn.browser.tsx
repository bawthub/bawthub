// TASK-3691 regression: "nothing moves on tab switch or reconnect", and the
// stream is the only source of truth. Run against dev Vite (every query
// disabled, no backend writes):
// await (await import('/src/app/chat/viewport/tabReturn.browser.tsx')).verifyAllWidths()
// For a short chat (no scroll room) and a long followed chat, at 1440 and 390:
//   - idle tab return with a live socket: no reconnect, no app:resync, zero
//     data requests, zero rows move;
//   - covered reconnect (same boot id, gapless replay verdict): no app:resync,
//     no rebase, zero data requests, zero rows move;
//   - control: an uncovered verdict and a new boot id DO resync, so the probe
//     can see a resync when one happens;
//   - a bottom image growing after first paint: a followed long chat keeps its
//     bottom pinned in every frame; a short chat grows at the bottom only, so
//     no row above it moves (ui-ux principle 4).
import React, { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageList from '../MessageList';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import { createSseResumeLifecycle } from '../stream/sseResumeLifecycle';
import { useChatScrollLock } from './useChatScrollLock';
import { createLayoutFrameSampler } from './layoutFrame.browser';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

const noop = () => {};
const frame = () => new Promise(requestAnimationFrame);
const author = canonicalMessageAuthor('bot', 'tab-fixture');
const rows = (n: number): Message[] => Array.from({ length: n }, (_, i) => ({ id: `tab-row-${i}`, role: i % 2 ? 'assistant' : 'user',
  content: `Fixture row ${i}.\n\n${'Existing content. '.repeat(12)}`, timestamp: `2026-11-01T14:${String(i).padStart(2, '0')}:00Z`, animate: false }));
const IMAGE_GROWTH_PX = 240;

type Api = { container: HTMLDivElement };
function Fixture({ bot, expose }: { bot: string; expose: (api: Api) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = useChatStore(s => s.bots[bot].messages);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: false });
  useLayoutEffect(() => expose({ container: scroll.current! }));
  return <div style={{ height: 700, display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={messages} activityForMessage={{}} selectedBotPendingTurns={new Map()}
    hasMore={false} oldestTimestamp={null} isLoading={false} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={null} selectedBot={bot}
    selectedBotAuthor={author} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} /></div>;
}

async function verifyChat(width: number, size: 'short' | 'long') {
  const bot = `tab-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  useChatStore.getState().setMessages(bot, rows(size === 'short' ? 1 : 30));
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
    <Fixture bot={bot} expose={v => { api = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
  for (let i = 0; i < 30; i++) await frame();
  api.container.scrollTop = api.container.scrollHeight;
  for (let i = 0; i < 10; i++) await frame();

  // Every data read the page makes, and every recovery signal, while measured.
  const realFetch = window.fetch;
  const reads: string[] = [];
  // The host page's own sign-in probe is not chat data; everything else counts.
  let loading = 0;
  window.fetch = async (input, init) => {
    if (!String(input).startsWith('/api/chat/auth')) reads.push(String(input));
    loading++;
    try { return await realFetch(input, init); } finally { loading--; }
  };
  // The host page may still be finishing its own load; measure once it is quiet.
  for (let quiet = 0, seen = -1; quiet < 5; seen = reads.length) {
    await new Promise(r => setTimeout(r, 400));
    quiet = loading === 0 && seen === reads.length ? quiet + 1 : 0;
  }
  const signals: string[] = [];
  const onSignal = (e: Event) => signals.push(e.type === 'app:resync' ? `resync:${(e as CustomEvent).detail?.reason}` : e.type);
  window.addEventListener('app:resync', onSignal);
  window.addEventListener('app:sse-long-gap', onSignal);

  const positions = () => [...api.container.querySelectorAll<HTMLElement>('[data-index]')]
    .map(el => `${el.dataset.index}:${Math.round(el.getBoundingClientRect().top)}:${el.offsetHeight}`).join(' ');
  const gap = () => api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop;
  const watch = async (ms: number) => {
    const out = [positions()];
    const t0 = performance.now();
    while (performance.now() - t0 < ms) { await frame(); out.push(positions()); }
    return out;
  };

  // A live socket: it saw a frame just now.
  let reconnects = 0;
  const st = { es: { readyState: 1, close: noop } as unknown as EventSource, reconnectTimer: null, attempt: 0, wasHidden: false,
    hiddenAt: null, disconnectedAt: null, pendingGapMs: 0, lastActivityAt: Date.now() };
  const life = createSseResumeLifecycle(st, () => false, () => { reconnects++; });
  life.resyncAfterHello(0, true, 'boot-a');
  life.onSinceReplay('{"covered":true}');
  const baseline = positions();
  signals.length = 0; reads.length = 0;

  // 1. Idle tab return.
  const hidden = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
  const setVisibility = (v: DocumentVisibilityState) => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  setVisibility('hidden'); life.onVisibilityChange();
  await frame();
  st.lastActivityAt = Date.now();
  setVisibility('visible'); life.onVisibilityChange();
  const tabFrames = await watch(600);
  const tab = { reconnects, signals: [...signals], reads: [...reads], moved: tabFrames.filter(p => p !== baseline).length };

  // 2. Covered reconnect (same boot, gapless verdict).
  signals.length = 0; reads.length = 0;
  life.noteDropped();
  const coveredHelloSync = life.resyncAfterHello(1500, true, 'boot-a');
  life.onSinceReplay('{"covered":true}');
  const coveredFrames = await watch(600);
  const covered = { restart: coveredHelloSync, signals: [...signals], reads: [...reads], moved: coveredFrames.filter(p => p !== baseline).length };

  // 3. Control: an uncovered verdict and a restarted app both resync.
  signals.length = 0;
  life.resyncAfterHello(1500, true, 'boot-a');
  life.onSinceReplay('{"covered":false}');
  const restarted = life.resyncAfterHello(1500, true, 'boot-b');
  const control = { signals: [...signals], restarted };

  window.fetch = realFetch;
  window.removeEventListener('app:resync', onSignal);
  window.removeEventListener('app:sse-long-gap', onSignal);
  if (hidden) delete (document as unknown as Record<string, unknown>).visibilityState;

  // 4. The newest row's image grows after first paint.
  const last = () => [...api.container.querySelectorAll<HTMLElement>('[data-index]')]
    .sort((a, b) => +a.dataset.index! - +b.dataset.index!).at(-1)!;
  const above = () => [...api.container.querySelectorAll<HTMLElement>('[data-index]')]
    .sort((a, b) => +a.dataset.index! - +b.dataset.index!).slice(0, -1)
    .map(el => Math.round(el.getBoundingClientRect().top)).join(' ');
  // Followed = the transcript overflows (a short chat on a narrow phone may).
  const followed = api.container.scrollHeight > api.container.clientHeight + 1;
  const img = document.createElement('div');
  img.style.height = '0px';
  (last().querySelector<HTMLElement>('[data-msg-id]') ?? last()).append(img);
  await frame();
  // Sample in the observer phase, after the scroll owner's correction.
  const sampler = createLayoutFrameSampler();
  await sampler.next();
  const aboveBefore = above();
  // A short chat's growth stays within its free space; past it the chat
  // overflows and is a followed chat (the long case).
  const content = api.container.firstElementChild as HTMLElement;
  const free = api.container.clientHeight - content.offsetHeight - (parseFloat(getComputedStyle(api.container).paddingBottom) || 0);
  img.style.height = `${followed ? IMAGE_GROWTH_PX : Math.max(40, Math.min(IMAGE_GROWTH_PX, free - 40))}px`;
  const growthFrames: { gap: number; above: string }[] = [];
  const t0 = performance.now();
  while (performance.now() - t0 < 300) { await sampler.next(); growthFrames.push({ gap: gap(), above: above() }); }
  sampler.dispose();
  const growth = followed
    ? { pinnedEveryFrame: growthFrames.every(f => Math.abs(f.gap) <= 1) }
    : { nothingAboveMoved: growthFrames.every(f => f.above === aboveBefore), aboveBefore, aboveFrames: [...new Set(growthFrames.map(f => f.above))], free };

  const checks = {
    tabNoReconnect: tab.reconnects === 0,
    tabNoResync: tab.signals.length === 0,
    tabZeroReads: tab.reads.length === 0,
    tabNothingMoved: tab.moved === 0,
    coveredNoResync: covered.signals.length === 0 && covered.restart === false,
    coveredZeroReads: covered.reads.length === 0,
    coveredNothingMoved: covered.moved === 0,
    controlResyncs: control.signals.filter(s => s.startsWith('resync:')).length === 2 && control.restarted,
    imageGrowth: Object.values(growth).every(Boolean),
  };
  flushSync(() => root.unmount()); client.clear(); host.remove();
  useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; });
  return { width, size, followed, ok: Object.values(checks).every(Boolean), checks, tab, covered, control, growth };
}

export async function verifyAllWidths() {
  const results = [];
  for (const width of [1440, 390]) for (const size of ['short', 'long'] as const) results.push(await verifyChat(width, size));
  return { ok: results.every(r => r.ok), results };
}
