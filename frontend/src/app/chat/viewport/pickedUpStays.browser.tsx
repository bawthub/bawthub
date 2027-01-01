// TASK-4866 regression: messages sent into a running turn wait with their buttons,
// then say "Delivered" once the bot reads them. One, two or three read together:
// nothing on the page moves, on any painted frame.
// Run: node scripts/browser-checks/run.mjs picked-up-stays
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatStreamProvider } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { handleTurnStart } from '../commitServerOriginatedTurn';
import type { TurnStartEvent } from '../unifiedEventTypes';
import { handleSteerMessage } from '../unifiedSteerMessageHandler';
import { useQueuedSteers } from '../turns/queuedSteers';
import { Fixture, type Api } from './queuedRowsStay.browser';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';
import { BOTS_QUERY_KEY } from '@/lib/useBots';

const USER = 'fixture-user';
const START = Date.parse('2026-11-01T15:00:00Z') / 1000;
const SENT = ['Check the spring numbers too.', 'And leave the old file where it is.', `Then tell me what changed${', and why it had to'.repeat(12)}.`];
const frame = () => new Promise(requestAnimationFrame);
const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
const shot = (label: string) => (window as unknown as { __shot?: (label: string) => Promise<void> }).__shot?.(label);
const history: Message[] = Array.from({ length: 8 }, (_, i) => ({ id: `picked-history-${i}`, role: i % 2 ? 'assistant' : 'user',
  content: `Earlier row ${i}.\n\n${'Existing content. '.repeat(12)}`, timestamp: START - 600 + i, animate: false }));

async function pickUp(count: number) {
  const bot = `picked-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(BOTS_QUERY_KEY, [{ slug: bot, name: 'Fixture', tags: [], agent_backend: 'claude-code', include_in_global_search: true }]);
  const root = createRoot(host);
  const ids = SENT.slice(0, count).map((_, n) => `${bot}-sent-${n}`);
  const say = (id: string, state: string) => useQueuedSteers.getState().lifecycle({ message_id: id, bot_id: bot, user_id: USER, turn_id: `${bot}-turn`,
    state, user_authored: true, can_cancel: true, can_escalate: true });
  let api!: Api;
  useChatStore.getState().setMessages(bot, history);
  try {
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <Fixture bot={bot} dock={false} expose={v => { api = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    handleTurnStart({ _type: 'turn_start', turn_id: `${bot}-turn`, trigger_message_id: `${bot}-running`, assistant_message_id: `${bot}-reply`, bot_id: bot,
      user_id: USER, role: 'user', content: 'Go through the yearly report.', author: { entity_type: 'user', entity_id: USER }, session_id: null, ts: START } as unknown as TurnStartEvent);
    const reply = Array.from({ length: 14 }, (_, i) => `Report line ${i}.`).join('\n\n');
    useChatStore.getState().setPartialResponse(bot, `${bot}-running`, reply);
    for (const [n, id] of ids.entries()) {
      // Below what the reply says so far, as the server places it.
      handleSteerMessage({ _type: 'steer_message', bot_id: bot, user_id: USER, turn_id: `${bot}-turn`, message_id: id, session_id: '', content: SENT[n],
        author: { entity_type: 'user', entity_id: USER }, interrupt_source_message_id: `${bot}-running`, interrupt_content_offset: reply.length, ts: START + 10 + n });
      say(id, 'queued');
    }
    await wait(1600); // the buttons show after a second
    /** The top of every message, and of the reply's lines, on screen. */
    const tops = () => {
      const pane = api.container;
      const at = new Map<string, number>();
      for (const row of pane.querySelectorAll<HTMLElement>('[data-msg-id]')) at.set(row.dataset.msgId!, row.getBoundingClientRect().top);
      for (const p of pane.querySelectorAll('p')) if (/^Report line \d+\.$/.test(p.textContent!)) at.set(p.textContent!, p.getBoundingClientRect().top);
      return at;
    };
    const buttons = () => ids.map(id => [...api.container.querySelectorAll(`[data-msg-id="${id}"] [data-queued-actions] button`)].map(b => b.getAttribute('aria-label')).join());
    const heights = () => ids.map(id => api.container.querySelector<HTMLElement>(`[data-msg-id="${id}"]`)?.offsetHeight);
    const offered = buttons();
    const before = tops();
    const waiting = heights();
    await shot(`${count}-waiting`);
    for (const id of ids) say(id, 'started');
    let most = 0;
    for (let i = 0; i < 60; i++) {
      await frame();
      for (const [key, top] of tops()) if (before.has(key)) most = Math.max(most, Math.abs(top - before.get(key)!));
    }
    await shot(`${count}-delivered`);
    const labels = [...api.container.querySelectorAll('[role=status]')].filter(el => el.textContent === 'Delivered');
    const delivered = labels.length;
    /** From "Delivered" to its time, however long the message is. */
    const gaps = labels.map(el => Math.round(el.parentElement!.querySelector('[data-user-receipt]')!.getBoundingClientRect().left - el.getBoundingClientRect().right));
    const checks = {
      timeRightBesideIt: gaps.every(gap => gap === 12),
      offersItsButtons: offered.every(names => names === 'Edit,Cancel & delete,Interrupt now'),
      saysDelivered: delivered === count,
      watchedTheReply: [...before.keys()].filter(key => key.startsWith('Report')).length > 3 && ids.every(id => before.has(id)),
      nothingMoves: most <= 1,
    };
    return { name: `${count} picked up`, ok: Object.values(checks).every(Boolean), checks, detail: { most, gaps, waiting, delivered: heights() } };
  } finally {
    flushSync(() => root.unmount()); client.clear(); host.remove();
    for (const id of ids) useQueuedSteers.getState().remove(id);
    useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; const activeTurnsByBot = { ...s.activeTurnsByBot }; delete activeTurnsByBot[bot]; return { bots, activeTurnsByBot }; });
  }
}

export async function verifyPickedUpStays() {
  const results = [];
  for (const count of [1, 2, 3]) {
    const result = await pickUp(count);
    console.info('picked-up-stays', window.innerWidth, JSON.stringify(result.detail));
    results.push(result);
  }
  return { width: window.innerWidth, ok: results.every(r => r.ok), results };
}
