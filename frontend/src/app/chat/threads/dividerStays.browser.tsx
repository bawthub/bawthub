/** Browser check: a conversation divider is there when its row is first painted,
 * or goes in once that row is out of sight. Queued messages, own sends and /new replies are drawn before the
 * server says which conversation they are in, and nothing on screen may move then.
 */
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { VoiceCallProvider } from '@/app/VoiceCallContext';
import { PreferencesProvider } from '@/lib/preferences';
import { handleTurnStart } from '../commitServerOriginatedTurn';
import { canonicalMessageAuthor } from '../messageAuthor';
import { ChatStreamProvider } from '../stream/ChatStreamContext';
import { useOrdinaryQueuedDeliveries } from '../turns/ordinaryQueuedDeliveries';
import { useStartingOrdinaryTurns } from '../turns/startingQueuedTurns';
import type { InterBotDeliveryEvent, TurnCompleteEvent, TurnStartEvent } from '../unifiedEventTypes';
import { handleInterBotDelivery } from '../unifiedInterBotDeliveryHandler';
import { useChatStore, type Message } from '../useChatStore';
import { handleTurnComplete } from '../useUnifiedEventStream';
import { Fixture, type Api } from '../viewport/queuedRowsStay.browser';

const frame = () => new Promise(requestAnimationFrame);
const START = Date.parse('2026-11-01T15:00:00Z') / 1000;
const sender = { entity_type: 'bot', entity_id: 'sender-fixture', display_name: 'Sender', color: 'violet', status: 'canonical' };
const OLD = 'conversation-old';
const NEW = 'conversation-new';
type Case = 'queued message' | 'unqueued message' | 'own send' | 'new chat' | 'same conversation';

async function replay(which: Case) {
  const bot = `divider-fixture-${crypto.randomUUID()}`;
  const id = (name: string) => `${bot}-${name}`;
  const history: Message[] = Array.from({ length: 12 }, (_, i) => ({ id: id(`history-${i}`), role: i % 2 ? 'assistant' : 'user', sessionId: OLD,
    content: `Earlier row ${i}.\n\n${'Existing content. '.repeat(16)}`, timestamp: START - 600 + i, animate: false }));
  const own = which === 'own send' || which === 'new chat';
  const content = which === 'new chat' ? '/new' : own ? 'Next question.' : "Message from bot 'sender-fixture': Next piece of work.";
  const session = which === 'same conversation' ? OLD : NEW;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  const mount = (key: string) => flushSync(() => root.render(<MemoryRouter key={key}><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
    <Fixture bot={bot} dock={false} expose={v => { api = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
  const checks: Record<string, boolean> = {};
  const problems: string[] = [];
  // Whether each row, by its stable key, was painted with a divider.
  const drawn = new Map<string, boolean>();
  let unseen = 0;
  const watch = (phase: string) => {
    const view = api.container.getBoundingClientRect();
    for (const row of api.container.querySelectorAll<HTMLElement>('[data-msg-key]')) {
      const key = row.dataset.msgKey!;
      const divided = !!row.querySelector('[data-session-divider]');
      if (drawn.has(key) && drawn.get(key) !== divided) {
        const at = row.getBoundingClientRect();
        if (divided && (at.bottom <= view.top + 1 || at.top >= view.bottom - 1)) unseen++;
        else problems.push(`${phase}: divider ${divided ? 'came' : 'went'} on ${key.replace(bot, '')}`);
      }
      drawn.set(key, divided);
    }
  };
  // The held message is drawn outside the list, so its words are followed instead.
  const place = () => {
    const walker = document.createTreeWalker(api.container, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.nodeValue!.indexOf('Next piece of work.');
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at); range.setEnd(node, at + 4);
      return range.getBoundingClientRect().top;
    }
    return null;
  };
  const drawnDivided = () => [...api.container.querySelectorAll('[data-session-divider]')].map(el => el.closest<HTMLElement>('[data-msg-id]')!.dataset.msgId!.replace(`${bot}-`, ''));
  const phase = async (name: string, change: () => void, frames = 15) => {
    change();
    for (let i = 0; i < frames; i++) { await frame(); watch(name); }
  };
  try {
    useChatStore.getState().setMessages(bot, history);
    mount('open');
    await phase('open', () => {}, 20);
    const deliver = (status: InterBotDeliveryEvent['status'], revision: number) => handleInterBotDelivery({
      _type: 'inter_bot_delivery', delivery_id: id('delivery'), status, sender_bot_id: 'sender-fixture', target_bot_id: bot, bot_id: bot,
      user_id: 'fixture-user', ordinary_chat: false, attempt_count: 0, revision, ts: START + revision,
      ...(status === 'QUEUED' ? { wait_reason: { kind: 'turn_running', gate: null },
        held_message: { message_id: id('next'), user_id: 'fixture-user', session_id: null, text: content, author: sender } } : {}) });
    if (which === 'queued message' || which === 'same conversation') {
      await phase('queued', () => deliver('QUEUED', 1));
      await phase('handed over', () => deliver('DISPATCHING', 2));
    } else if (own) {
      await phase('sent', () => useChatStore.getState().setMessages(bot, [...history, { id: id('next'), role: 'user', content, timestamp: START, animate: false,
        author: canonicalMessageAuthor('user', 'fixture-user') }]));
    }
    const before = place();
    const trace: (number | null)[] = [before];
    await phase('started', () => handleTurnStart({ _type: 'turn_start', turn_id: id('turn'), trigger_message_id: id('next'), assistant_message_id: id('reply'),
      bot_id: bot, user_id: 'fixture-user', role: 'user', content, author: own ? undefined : sender, session_id: session, ts: START + 3 } as unknown as TurnStartEvent));
    trace.push(place());
    if (which === 'queued message') {
      const list = api.container.querySelector(`[data-msg-id="${id('next')}"]`);
      checks.joinsTheList = before !== null && !!list;
    }
    for (let n = 1; n <= 4; n++) await phase('streaming', () => useChatStore.getState().setPartialResponse(bot, id('next'), Array.from({ length: n }, (_, i) => `Answer line ${i}.`).join('\n\n')), 5);
    await (window as unknown as { __shot?: (label: string) => Promise<void> }).__shot?.(`${which.replace(/ /g, '-')}-streaming`);
    await phase('finished', () => handleTurnComplete({ _type: 'turn_complete', turn_id: id('turn'), assistant_message_id: id('reply'),
      bot_id: bot, user_id: 'fixture-user', session_id: session, status: 'completed', response_text: 'Answer line 0.\n\nAnswer line 1.\n\nAnswer line 2.\n\nAnswer line 3.', ts: START + 9 } as TurnCompleteEvent), 30);
    // The saved copies arrive, now naming their conversation.
    await phase('history refreshed', () => useChatStore.getState().setMessages(bot, useChatStore.getState().bots[bot]!.messages.map(m => ({ ...m, sessionId: m.sessionId ?? session }))));
    const live = drawnDivided();
    checks.liveDividers = live.join() === (which === 'unqueued message' ? 'next' : which === 'new chat' ? 'reply' : '');
    checks.dividersStay = problems.length === 0;
    const jumps = problems.length;
    // More arrives until the row is out of sight: its divider goes in unseen, and the page stays at the end.
    const more: Message[] = Array.from({ length: 6 }, (_, i) => ({ id: id(`more-${i}`), role: i % 2 ? 'assistant' : 'user', sessionId: session,
      content: `Later row ${i}.\n\n${'More content. '.repeat(60)}`, timestamp: START + 20 + i, animate: false }));
    await phase('pushed out of sight', () => useChatStore.getState().setMessages(bot, [...useChatStore.getState().bots[bot]!.messages, ...more]), 30);
    const pane = api.container;
    checks.endStaysInView = Math.abs(pane.scrollHeight - pane.scrollTop - pane.clientHeight) <= 1;
    checks.dividerWentInUnseen = unseen === (which === 'queued message' || which === 'own send' ? 1 : 0);
    checks.finishedMatchesReopened = drawnDivided().join() === (which === 'same conversation' ? '' : which === 'new chat' ? 'reply' : 'next');
    checks.nothingSeenMoving = problems.length === 0;
    drawn.clear();
    mount('opened again');
    await phase('opened again', () => {}, 20);
    await (window as unknown as { __shot?: (label: string) => Promise<void> }).__shot?.(`${which.replace(/ /g, '-')}-reopened`);
    checks.rightWhenReopened = drawnDivided().join() === (which === 'same conversation' ? '' : which === 'new chat' ? 'reply' : 'next');
    checks.staysWhenReopened = problems.length === jumps;
    return { name: `${which}${problems.length ? ` [${[...new Set(problems)].join('; ')}]` : ''}`, ok: Object.values(checks).every(Boolean), checks, trace };
  } finally {
    flushSync(() => root.unmount()); client.clear(); host.remove();
    useOrdinaryQueuedDeliveries.getState().retire(id('next'), id('delivery'));
    useStartingOrdinaryTurns.getState().end(id('next'), id('delivery'));
    useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; const activeTurnsByBot = { ...s.activeTurnsByBot }; delete activeTurnsByBot[bot]; return { bots, activeTurnsByBot }; });
  }
}

export async function verifyDividerStays() {
  const results = [];
  for (const which of ['queued message', 'unqueued message', 'own send', 'new chat', 'same conversation'] as const) results.push(await replay(which));
  // The same send with no change of conversation is the measure of what a turn start moves by itself.
  const [queued, same] = [results[0], results[4]];
  const samePlace = queued.trace.every((top, i) => top !== null && same.trace[i] !== null && Math.abs(top - same.trace[i]!) <= 1);
  return { width: window.innerWidth, ok: samePlace && results.every(r => r.ok), samePlace, results };
}
