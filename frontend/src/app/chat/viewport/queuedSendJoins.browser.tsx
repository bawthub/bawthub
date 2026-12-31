// TASK-4901 regression: messages sent while the last one still waits go into its
// bubble. Every painted frame of the whole send is checked: a second bubble that
// shows for one of them is a failure, whatever the server is slow to answer.
// Run: node scripts/browser-checks/run.mjs queued-send-joins
import React, { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageList from '../MessageList';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useSendMessage, type UseSendMessageArgs } from '../stream/useSendMessage';
import { useChatStore, type Message } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import { handleTurnStart } from '../commitServerOriginatedTurn';
import { handleInterBotDelivery } from '../unifiedInterBotDeliveryHandler';
import type { TurnStartEvent } from '../unifiedEventTypes';
import { useLiveTurnMessages } from '../turns/liveTurns';
import { useQueuedFolds } from '../turns/queuedRuns';
import { setCurrentDisplayedThread } from '../threads/currentDisplayedThread';
import { useChatScrollLock } from './useChatScrollLock';
import { BOTS_QUERY_KEY } from '@/lib/useBots';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

const noop = () => {};
const USER = 'fixture-user';
const START = Date.parse('2026-11-01T15:00:00Z') / 1000;
const PARTS = ['First thought about it.', 'And a second one.', 'One more, then done.'];
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** After the frame is painted, so only what a person sees is sampled. */
const painted = () => new Promise<void>(resolve => requestAnimationFrame(() => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => resolve();
  channel.port2.postMessage(null);
}));
const history: Message[] = Array.from({ length: 12 }, (_, i) => ({ id: `join-history-${i}`, role: i % 2 ? 'assistant' : 'user',
  content: `Earlier row ${i}.\n\n${'Existing content. '.repeat(8)}`, timestamp: START - 600 + i, animate: false }));

type Send = ReturnType<typeof useSendMessage>;
function Fixture({ bot, steers, expose }: { bot: string; steers: boolean; expose: (send: Send, pane: HTMLDivElement) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = useChatStore(s => s.bots[bot].messages);
  const chatStream = useChatStream();
  const pending = useLiveTurnMessages(bot, null);
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: true });
  const send = useSendMessage({ selectedBot: bot, selectedUser: USER, isAgentBot: true, canSteer: steers, steerTurnId: steers ? `${bot}-turn` : null,
    injectUserPrefix: false, ttsMode: false, isTouchDevice: true, chatStream,
    imageAttach: { hasImages: false, images: [] } as unknown as UseSendMessageArgs['imageAttach'], setInputValue: noop, setIsLoading: noop });
  useLayoutEffect(() => expose(send, scroll.current!));
  return <div className="chat-history-pane" style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={messages} activityForMessage={{}} selectedBotPendingTurns={pending}
    hasMore={false} oldestTimestamp={null} isLoading isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={null} selectedBot={bot}
    selectedBotAuthor={canonicalMessageAuthor('bot', bot)} selectedUser={USER} colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} /></div>;
}

type Kind = 'into the turn' | 'behind the turn' | 'from one bot' | 'from two bots';
interface Sample { bubbles: number; buttons: number; parts: number }

async function run(kind: Kind) {
  const bot = `join-fixture-${crypto.randomUUID()}`;
  const steers = kind === 'into the turn';
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(BOTS_QUERY_KEY, [{ slug: bot, name: 'Fixture', tags: [], agent_backend: 'claude-code', include_in_global_search: true }]);
  const realFetch = window.fetch;
  const asked: { text: string; join?: string }[] = [];
  let head: { id: string; reply: string } | null = null;
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (init?.method === 'POST' && (pathname === '/api/chat' || pathname === '/api/chat/steer')) {
      const body = JSON.parse(String(init.body));
      const id = body.messageId ?? body.user_message_id;
      asked.push({ text: body.message ?? body.messages[0].content, join: body.join });
      await wait(250); // a slow connection
      const joined = !!body.join && body.join === head?.id;
      if (!joined) head = { id, reply: body.assistant_message_id };
      if (pathname === '/api/chat/steer') {
        return Response.json({ ok: true, persisted: true, can_cancel: true, can_escalate: true, joined_to: joined ? head!.id : null });
      }
      const receipt = { object: 'chat.completion.queued', turn_id: `turn-${head!.id}`, delivery_id: `delivery-${head!.id}`, status: 'QUEUED',
        user_message_id: head!.id, assistant_message_id: head!.reply, wait_reason: { kind: 'turn_running', gate: null },
        ...(joined ? { joined_message_id: id, joined_text: asked.map(a => a.text).join('\n\n') } : {}) };
      return new Response(`data: ${JSON.stringify(receipt)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (pathname === '/api/chat/turn-logs') return Response.json({ turns: [{ id: `${bot}-turn`, trigger_message_id: `${bot}-running`, status: 'running', steer_caps: steers ? ['next'] : [] }] });
    return realFetch(input, init);
  };
  const deliver = (n: number) => {
    const from = kind === 'from two bots' && n % 2 ? 'other-fixture' : 'sender-fixture';
    const messageId = `${bot}-held-${n}`;
    useQueuedFolds.getState().setOpen(messageId, true);
    handleInterBotDelivery({ _type: 'inter_bot_delivery', delivery_id: `delivery-${messageId}`, status: 'QUEUED', sender_bot_id: from, target_bot_id: bot, bot_id: bot,
      user_id: USER, ordinary_chat: false, attempt_count: 0, revision: 1, ts: START + 10 + n, wait_reason: { kind: 'turn_running', gate: null },
      held_message: { message_id: messageId, user_id: USER, session_id: null, text: `Message from bot '${from}': ${PARTS[n]}`, join_key: '["",""]',
        author: { entity_type: 'bot', entity_id: from, display_name: from, color: 'violet', status: 'canonical' } } });
  };
  const root = createRoot(host);
  let send!: Send;
  let pane!: HTMLDivElement;
  setCurrentDisplayedThread(bot, null);
  useChatStore.getState().setMessages(bot, history);
  const samples: Sample[] = [];
  try {
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <Fixture bot={bot} steers={steers} expose={(s, p) => { send = s; pane = p; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    handleTurnStart({ _type: 'turn_start', turn_id: `${bot}-turn`, trigger_message_id: `${bot}-running`, assistant_message_id: `${bot}-reply`, bot_id: bot,
      user_id: USER, role: 'user', content: 'Do the long job.', author: { entity_type: 'user', entity_id: USER }, session_id: null, ts: START } as unknown as TurnStartEvent);
    useChatStore.getState().setPartialResponse(bot, `${bot}-running`, 'Working on it.');
    for (let i = 0; i < 20; i++) await painted();
    const known = new Set([...pane.querySelectorAll<HTMLElement>('[data-msg-id]')].map(el => el.dataset.msgId));
    const sample = () => {
      const added = [...pane.querySelectorAll<HTMLElement>('[data-msg-id]')].filter(el => !known.has(el.dataset.msgId));
      const text = added.map(el => el.textContent).join(' ');
      samples.push({ bubbles: added.length, parts: PARTS.filter(part => text.includes(part)).length,
        buttons: [...pane.querySelectorAll('button')].filter(b => /^Cancel (& delete|delivery)$/.test(b.getAttribute('aria-label') ?? '')).length });
    };
    let done = false;
    const watching = (async () => { while (!done) { await painted(); sample(); } })();
    for (let n = 0; n < PARTS.length; n++) {
      if (kind.startsWith('from')) deliver(n); else void send(PARTS[n]);
      await wait(120); // faster than the answers
    }
    if (kind !== 'from two bots') await (window as unknown as { __shot?: (label: string) => Promise<void> }).__shot?.(`${kind.replaceAll(' ', '-')}-unanswered`);
    await wait(1800); // every answer, and past the time a left-behind row waits
    done = true;
    await watching;
    const more = [...pane.querySelectorAll('button')].find(b => /^Show \d+ more/.test(b.innerText));
    if (more) { more.click(); for (let i = 0; i < 20; i++) await painted(); }
    await (window as unknown as { __shot?: (label: string) => Promise<void> }).__shot?.(kind.replaceAll(' ', '-'));
    const own = [...pane.querySelectorAll<HTMLElement>('[data-msg-id]')].filter(el => !known.has(el.dataset.msgId)).map(el => el.innerText);
    const folded = !!pane.querySelector('[data-queued-fold-button][aria-expanded="false"]');
    return { samples, asked, own, folded };
  } finally {
    window.fetch = realFetch;
    setCurrentDisplayedThread(bot, null);
    flushSync(() => root.unmount()); client.clear(); host.remove();
    useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; });
  }
}

export async function verifyQueuedSendJoins() {
  const into = await run('into the turn');
  const behind = await run('behind the turn');
  const oneBot = await run('from one bot');
  const twoBots = await run('from two bots');
  type Run = Awaited<ReturnType<typeof run>>;
  const most = (r: Run, key: keyof Sample) => Math.max(...r.samples.map(s => s[key]));
  /** One bubble on every frame since the first, gaining a paragraph at a time. */
  const oneBubble = (r: Run) => {
    const seen = r.samples.slice(r.samples.findIndex(s => s.bubbles > 0));
    const inOrder = r.own.length === 1 && PARTS.every((part, i) => i === 0 || r.own[0].indexOf(part) > r.own[0].indexOf(PARTS[i - 1]));
    return seen.length > 30 && seen.every((s, i) => s.bubbles === 1 && s.parts >= (seen[i - 1]?.parts ?? 1)) && most(r, 'buttons') <= 1 && inOrder;
  };
  const sentOnce = (r: Run) => JSON.stringify(r.asked.map(a => a.text)) === JSON.stringify(PARTS);
  const checks = {
    oneBubbleIntoTheTurn: oneBubble(into), sentOnceIntoTheTurn: sentOnce(into),
    oneBubbleBehindTheTurn: oneBubble(behind), sentOnceBehindTheTurn: sentOnce(behind),
    whatWasSentIsInView: !behind.folded && !into.folded,
    oneBubbleFromOneBot: oneBubble(oneBot),
    twoBotsStaySeparate: twoBots.own.length === 3,
  };
  const phases = (r: Run) => ({ ...r, samples: r.samples.filter((s, i) => i === 0 || JSON.stringify(s) !== JSON.stringify(r.samples[i - 1])) });
  return { width: window.innerWidth, ok: Object.values(checks).every(Boolean), checks, into: phases(into), behind: phases(behind), oneBot: phases(oneBot), twoBots: phases(twoBots) };
}
