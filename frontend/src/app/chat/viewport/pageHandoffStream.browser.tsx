// TASK-4765: a card for a page that needs its user opens one live stream while it
// stays in the chat. The card grows or shrinks when the page answers, which can move
// its own row out of the rows the chat keeps drawn. Taken out it is its old height
// again, so its row came back and asked for the page again, several times a second.
// Run: node scripts/browser-checks/run.mjs page-handoff-stream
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

const ROWS = 60;
/** As long as the server takes to answer, or less. */
const ANSWER_MS = 30;
const noop = () => {};
const none = new Map();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const author = canonicalMessageAuthor('bot', 'handoff-fixture');
const CHECK = { x: 0.1, y: 0.4, width: 0.7, height: 0.2, shape: 2 };

/** What the page's stream says first, by what it does to the card's height. */
const ANSWERS = {
  'the page is over': [{ type: 'state', state: 'cleared' }],
  'the page has a note': [{ type: 'state', state: 'waiting' },
    { type: 'view', picture: 'R0lGODlhAQABAAAAACw=', note: 'Another window is on top of the page, so only part of it can be shown here.', stuck: false, check: CHECK }],
};
type Answer = keyof typeof ANSWERS;

function fixture(bot: string, below: number) {
  const card = ROWS - 1 - below;
  // Prompts and replies in turn, with the card's row a reply.
  const messages: Message[] = Array.from({ length: ROWS }, (_, i) => ({
    id: `${bot}-${i}`, animate: false, content: `Message ${i}.`, timestamp: new Date(Date.UTC(2026, 10, 1, 15, i)).toISOString(),
    ...((card - i) % 2 ? { role: 'user' as const } : { role: 'assistant' as const, author, ...(i ? { replyToMessageId: `${bot}-${i - 1}` } : {}) }),
  }));
  const asked = messages[card - 1]!;
  const call: ToolActivityCall = {
    key: `${bot}-call`, toolUseId: `${bot}-call`, turnId: `${bot}-turn`, messageId: asked.id!, createdAt: String(asked.timestamp), index: 1, iteration: 1, textOffset: 0,
    name: 'mcp__bawthub__web_browse', arguments: { action: 'handoff', text: 'read when your order arrives' }, status: 'completed',
    result: [{ type: 'text', text: JSON.stringify({ untrusted_content: true, data: JSON.stringify({ title: 'One more step', handoff: {
      id: crypto.randomUUID().replaceAll('-', ''), site: 'shop.example', why: 'show your delivery date', until: Date.now() / 1000 + 600, url: 'https://shop.example/', check: CHECK } }) }) }],
  };
  return { messages, activity: { [asked.id!]: [call] } };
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

/** The card `below` rows above the end of the chat, left alone, then scrolled out of the drawn rows and back. */
async function verify(answer: Answer, below: number, opened: () => number) {
  const bot = `handoff-fixture-${crypto.randomUUID()}`;
  const data = fixture(bot, below);
  useChatStore.getState().setMessages(bot, data.messages);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  const before = opened();
  let el!: HTMLDivElement;
  const scroll = async (by: number) => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: by, bubbles: true }));
    el.scrollTop += by;
    await wait(60);
  };
  try {
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <Pane bot={bot} data={data} expose={(v) => { el = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    await wait(900);
    const still = opened() - before;
    for (let i = 0; i < 8; i++) await scroll(-250);
    for (let i = 0; i < 8; i++) await scroll(250);
    const streams = opened() - before;
    return { name: `${answer}, ${below} rows from the end: ${still} streams left alone, ${streams} once scrolled`, ok: streams <= 1, streams };
  } finally {
    flushSync(() => root.unmount());
    host.remove();
    // Only the isolated test bucket; never touch a real bot's messages.
    useChatStore.setState((state) => { const bots = { ...state.bots }; delete bots[bot]; return { bots }; });
  }
}

export async function verifyPageHandoffStream() {
  const real = { EventSource: window.EventSource, WebSocket: window.WebSocket };
  const handed = (url: string | URL) => String(url).includes('/api/page-handoffs/');
  let streams = 0;
  let answer: Answer = 'the page is over';
  // Over HTTP/1.1 the page tries a socket first.
  window.WebSocket = new Proxy(real.WebSocket, { construct(Socket, [url, protocols]: [string, string[]?]) {
    if (handed(url)) throw new Error('not in this check');
    return new Socket(url, protocols);
  } });
  class Stream {
    readyState = 1;
    constructor() { streams += 1; }
    addEventListener(_type: string, listener: (event: { data: string }) => void) {
      const said = ANSWERS[answer];
      setTimeout(() => { for (const message of said) if (this.readyState === 1) listener({ data: JSON.stringify(message) }); }, ANSWER_MS);
    }
    close() { this.readyState = 2; }
  }
  window.EventSource = new Proxy(real.EventSource, { construct: (Source, [url]: [string]) => handed(url) ? new Stream() : new Source(url) });
  try {
    const results = [];
    for (answer of Object.keys(ANSWERS) as Answer[]) {
      // The drawn rows end 16 above the screen, which is somewhere in here at every width.
      for (let below = 18; below <= 24; below++) results.push(await verify(answer, below, () => streams));
    }
    return [...results, { name: 'the card is drawn and opens its stream', ok: results.every((result) => result.streams > 0) }];
  } finally {
    Object.assign(window, real);
  }
}
