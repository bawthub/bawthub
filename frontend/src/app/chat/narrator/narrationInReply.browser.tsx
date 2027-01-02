// TASK-4865 regression: what Narrator says about a reply sits between its steps,
// in bubbles that keep to their last lines. Nothing moves for someone reading
// further up, and the chat looks the same once saved and after a reload.
// Run: node scripts/browser-checks/run.mjs narration-in-reply
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';
import { useVoiceCallControls, type HeardLine } from '@/app/voiceCallControls';
import MessageList from '../MessageList';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import type { ToolActivityCall } from '../activity/agentActivity';
import { useChatScrollLock } from '../viewport/useChatScrollLock';

const noop = () => {};
const frames = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame); };
const START = Date.parse('2026-11-01T15:00:00Z') / 1000;
const iso = (after: number) => new Date((START + after) * 1000).toISOString();
const FIRST = 'I am looking at the garden lights now.\n\n';
const SECOND = 'The timer was an hour behind, so I set it again.\n\n';
const LONG = 'The garden lights have a timer of their own, and it is still on summer time. '.repeat(9).trim();
const SHORT = 'That is fixed, and the lights come on at five.';

type State = { text: string; calls: ToolActivityCall[]; done: boolean };
type Api = { set: (next: Partial<State>) => void; container: HTMLDivElement; controller: ReturnType<typeof useChatScrollLock> };

function Pane({ bot, prompt, initial, expose }: { bot: string; prompt: string; initial: State; expose: (api: Api) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const [state, setState] = useState(initial);
  const messages = useChatStore((s) => s.bots[bot].messages);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: !state.done });
  useLayoutEffect(() => expose({ container: scroll.current!, controller, set: (next) => setState((s) => ({ ...s, ...next })) }));
  return <div className="chat-history-pane" style={{ height: '100%', display: 'flex', flexDirection: 'column' }}><MessageList
    messages={messages} activityForMessage={{ [prompt]: state.calls }} selectedBotPendingTurns={state.done ? new Map() : new Map([['told-turn', prompt]])}
    hasMore={false} oldestTimestamp={null} isLoading={!state.done} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={state.done ? null : prompt} selectedBot={bot}
    selectedBotAuthor={canonicalMessageAuthor('bot', bot)} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} /></div>;
}

async function run(reader: 'following' | 'reading further up') {
  const bot = `told-fixture-${crypto.randomUUID()}`;
  const prompt = `${bot}-prompt`;
  const history: Message[] = Array.from({ length: 14 }, (_, i) => ({ id: `${bot}-history-${i}`, role: i % 2 ? 'assistant' : 'user',
    content: i % 2 ? 'The porch light is on and the back door is locked. '.repeat(4) : 'What is still on in the house?',
    author: i % 2 ? undefined : canonicalMessageAuthor('user', 'fixture-user'), timestamp: START - 600 + i, animate: false }));
  const asked: Message = { id: prompt, role: 'user', content: 'Why are the garden lights late?', author: canonicalMessageAuthor('user', 'fixture-user'), timestamp: START, animate: false };
  const call = (n: number, after: number, textOffset: number): ToolActivityCall => ({ key: `${bot}-call-${n}`, toolUseId: `${bot}-call-${n}`, turnId: 'told-turn', messageId: prompt,
    createdAt: iso(after), index: n, iteration: 1, name: n % 2 ? 'Read' : 'Bash', arguments: { command: 'sample command', path: '/fixture/sample.ts' }, result: 'Synthetic output', status: 'completed', textOffset });
  const line = (n: number, after: number): HeardLine => ({ id: `lv-${bot}-${n}`, bot, tells: prompt, at: START + after, answers: [] });
  const saved = (n: number, after: number, content: string, written: number): Message => ({ ...{ id: line(n, after).id, role: 'assistant' as const, content, tellsMessageId: prompt },
    timestamp: START + after, interruptContentOffset: written, animate: false });
  const heard = (which: HeardLine, text: string) => { for (const word of text.match(/\s*\S+/g)!) useVoiceCallControls.getState().botWordHeard(word, which); };
  const calls = [call(1, 5, FIRST.length), call(2, 8, FIRST.length), call(3, 30, FIRST.length), call(4, 50, (FIRST + SECOND).length)];
  const lines = [saved(1, 10, LONG, FIRST.length), saved(2, 35, SHORT, FIRST.length)];
  const reply: Message = { id: `${bot}-reply`, role: 'assistant', content: FIRST + SECOND, replyToMessageId: prompt, timestamp: iso(60), completedAt: iso(60), animate: false, author: canonicalMessageAuthor('bot', bot) };

  const before = useVoiceCallControls.getState();
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  let api!: Api;
  const mount = (forBot: string, forPrompt: string, initial: State) => {
    const root = createRoot(host);
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <Pane bot={forBot} prompt={forPrompt} initial={initial} expose={(v) => { api = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    return root;
  };
  const facts: Record<string, boolean> = {};
  const bubbles = () => [...host.querySelectorAll<HTMLElement>('.narrator-bubble')];
  /** What the reply shows, top to bottom. */
  const order = () => {
    const found: [number, string][] = [];
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue!;
      const name = text.startsWith('I am looking') ? 'text 1' : text.startsWith('The timer was') ? 'text 2' : null;
      const range = document.createRange();
      range.selectNodeContents(node);
      if (name) found.push([range.getBoundingClientRect().top, name]);
    }
    // A card far out of view is a box for now (TASK-3895).
    for (const card of host.querySelectorAll('[data-tool-expanded], [data-tool-card-box]')) found.push([card.getBoundingClientRect().top, 'tool']);
    for (const bubble of bubbles()) found.push([bubble.getBoundingClientRect().top, 'told']);
    return found.sort((a, b) => a[0] - b[0]).map(([, name]) => name).join(', ');
  };
  const threeLines = () => bubbles().every((bubble) => {
    const words = bubble.querySelector<HTMLElement>('.narrator-words')!;
    return words.clientHeight <= 3 * parseFloat(getComputedStyle(words).lineHeight) + 1;
  });
  const shot = (label: string) => (window as unknown as { __shot?: (label: string) => Promise<void> }).__shot?.(`${reader.replaceAll(' ', '-')}-${label}`);
  const orders: Record<string, string> = {};
  let root = null as ReturnType<typeof createRoot> | null;
  try {
    const store = useChatStore.getState();
    store.setMessages(bot, [...history, asked]);
    store.setPartialResponse(bot, prompt, FIRST);
    root = mount(bot, prompt, { text: FIRST, calls: calls.slice(0, 2), done: false });
    await frames(20);
    api.controller.unlockAndFollow({ settle: true });
    await frames(20);
    let watched: HTMLElement | null = null;
    if (reader === 'reading further up') {
      api.controller.setScrollSuspended(true);
      api.container.scrollTop = 200;
      await frames();
      api.controller.setScrollSuspended(false);
      api.controller.lock();
      await frames();
      const { top } = api.container.getBoundingClientRect();
      watched = [...host.querySelectorAll<HTMLElement>('[data-msg-id]')].find((row) => row.getBoundingClientRect().bottom > top) ?? null;
      if (!watched) throw new Error('nothing to read further up');
    }
    const from = watched?.getBoundingClientRect().top ?? 0;
    const tail = () => api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop;
    let still = true;
    let atEnd = true;
    const settled = async () => {
      await frames(12);
      if (watched) still &&= watched.isConnected && Math.abs(watched.getBoundingClientRect().top - from) <= 1;
      else atEnd &&= Math.abs(tail()) <= 2;
    };

    useVoiceCallControls.setState({ botHeard: true, botSpeaking: true, voiceLine: null, saidLines: [] });
    heard(line(1, 10), LONG.slice(0, 200));
    await settled();
    facts.shortWhileTalking = bubbles().length === 1 && threeLines();
    heard(line(1, 10), LONG.slice(200));
    await settled();
    facts.shortWhenLong = threeLines();
    if (!watched) {
      const bubble = bubbles()[0]!;
      const now = bubble.querySelector('.narrator-word')!.getBoundingClientRect();
      const box = bubble.querySelector('.narrator-words')!.getBoundingClientRect();
      facts.newestWordInView = now.top >= box.top - 1 && now.bottom <= box.bottom + 1;
    }
    await shot('1-telling');
    api.set({ calls: calls.slice(0, 3) });
    await settled();
    heard(line(2, 35), SHORT);
    await settled();
    orders.toldAgain = order();
    facts.newBubbleAfterTheStep = orders.toldAgain === 'text 1, tool, tool, told, tool, told';
    await shot('2-told-again');
    useChatStore.getState().setPartialResponse(bot, prompt, FIRST + SECOND);
    api.set({ calls });
    await settled();
    orders.live = order();
    await shot('3-went-on');
    for (const message of lines) useChatStore.getState().upsertMessage(bot, message);
    useVoiceCallControls.setState({ botHeard: false, botSpeaking: false, voiceLine: null, saidLines: [] });
    await settled();
    orders.saved = order();
    useChatStore.getState().upsertMessage(bot, reply);
    useChatStore.getState().clearPartialResponse(bot, prompt);
    api.set({ done: true });
    await settled();
    orders.finished = order();
    await shot('4-finished');
    if (watched) facts.readingStaysPut = still;
    else {
      facts.followsTheEnd = atEnd;
      const [bubble] = bubbles();
      const more = bubble!.querySelector<HTMLButtonElement>('.narrator-more');
      facts.onlyLongOnesOpen = !!more && !bubbles()[1]!.querySelector('.narrator-more');
      more?.click();
      await frames(12);
      const words = bubble!.querySelector<HTMLElement>('.narrator-words')!;
      facts.opensInFull = words.clientHeight === words.scrollHeight && !threeLines();
      bubble!.scrollIntoView({ block: 'nearest' });
      await shot('5-opened');
      more?.click();
      await frames(12);
      facts.closesAgain = threeLines();
    }
    flushSync(() => root!.unmount());

    // A fresh page has only what was saved: new ids, so nothing is remembered.
    const again = `${bot}-again`;
    const rename = (message: Message): Message => JSON.parse(JSON.stringify(message).replaceAll(bot, again));
    useChatStore.getState().setMessages(again, [...history, asked, ...lines, reply].map(rename));
    root = mount(again, `${again}-prompt`, { text: '', calls: JSON.parse(JSON.stringify(calls).replaceAll(bot, again)), done: true });
    await frames(20);
    orders.reloaded = order();
    facts.betweenTheSteps = orders.live === 'text 1, tool, tool, told, tool, told, text 2, tool';
    facts.sameOnceSaved = orders.saved === orders.live && orders.finished === orders.live;
    facts.sameAfterReload = orders.reloaded === orders.live;
    facts.noSideScroll = api.container.scrollWidth <= api.container.clientWidth;
    return { facts, orders };
  } finally {
    flushSync(() => root?.unmount());
    client.clear();
    host.remove();
    useVoiceCallControls.setState({ botHeard: before.botHeard, botSpeaking: before.botSpeaking, voiceLine: before.voiceLine, saidLines: before.saidLines, botReply: before.botReply });
    useChatStore.setState((s) => { const bots = { ...s.bots }; delete bots[bot]; delete bots[`${bot}-again`]; return { bots }; });
  }
}

export async function verifyNarrationInReply() {
  const checks = [];
  for (const reader of ['following', 'reading further up'] as const) {
    const { facts, orders } = await run(reader);
    const failed = Object.entries(facts).filter(([, ok]) => !ok).map(([fact]) => fact);
    checks.push({ name: failed.length ? `${reader} (not ${failed.join(', ')}; ${JSON.stringify(orders)})` : reader, ok: !failed.length });
  }
  return { ok: checks.every((c) => c.ok), checks };
}
