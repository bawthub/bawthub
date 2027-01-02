// TASK-5020 regression: in a call, the caller's words form where their message
// will land, above the messages waiting for the bot's next turn, and stay there
// as it is sent. The waiting messages used to be above the words until the
// message landed, then below it.
// Run: node scripts/browser-checks/run.mjs call-words-stay
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';
import { useVoiceCallControls, type VoiceCallControls } from '@/app/voiceCallControls';
import { ChatStreamProvider } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import { handleTurnStart } from '../commitServerOriginatedTurn';
import { handleInterBotDelivery } from '../unifiedInterBotDeliveryHandler';
import { useQueuedFolds } from '../turns/queuedRuns';
import type { TurnStartEvent } from '../unifiedEventTypes';
import { Fixture, type Api } from './queuedRowsStay.browser';

const USER = 'fixture-user';
const START = Date.parse('2026-11-01T15:00:00Z') / 1000;
const WORDS = 'Can you check the garden lights before it gets dark tonight please';
const history: Message[] = Array.from({ length: 12 }, (_, i) => ({ id: `call-history-${i}`, role: i % 2 ? 'assistant' : 'user',
  content: i % 2 ? 'The porch light is on and the back door is locked. The heating goes down at ten, and nothing else is scheduled before the morning.' : 'What is still on in the house?',
  author: i % 2 ? undefined : canonicalMessageAuthor('user', USER), timestamp: START - 600 + i, animate: false }));
/** After the frame is painted, so only what a person sees is sampled. */
const painted = () => new Promise<void>((done) => requestAnimationFrame(() => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); done(); };
  port2.postMessage(0);
}));

type Scene = 'sent' | 'typed elsewhere' | 'sent, tall queue' | 'started over' | 'over a reply' | 'answered by Narrator';
interface Sample { phase: string; words: number | null; wordsEnd: number | null; copies: number; queue: number; reply: number | null; narrator: number | null }

async function run(scene: Scene) {
  const bot = `call-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  const calls = useVoiceCallControls.getState();
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  const samples: Sample[] = [];
  const call = (conversationPhase: VoiceCallControls['conversationPhase'], extra: Partial<ReturnType<typeof useVoiceCallControls.getState>> = {}) =>
    useVoiceCallControls.setState({ controls: { inCall: true, isStarting: false, botLabel: 'Fixture', callDuration: 0, isMuted: false, isPaused: false,
      callBot: bot, conversationPhase, micLevel: () => 0 } as unknown as VoiceCallControls, ...extra });
  const start = (name: string, content: string, ts: number) => handleTurnStart({ _type: 'turn_start', turn_id: `${bot}-turn-${name}`, trigger_message_id: `${bot}-${name}`,
    assistant_message_id: `${bot}-reply-${name}`, bot_id: bot, user_id: USER, role: 'user', content, author: { entity_type: 'user', entity_id: USER }, session_id: null, ts } as unknown as TurnStartEvent);
  const stream = (name: string, lines: number) => useChatStore.getState().setPartialResponse(bot, `${bot}-${name}`, Array.from({ length: lines }, (_, i) => `Reply line ${i}.`).join('\n\n'));
  const queued = (n: number) => api.container.querySelector<HTMLElement>(`[data-msg-id="${bot}-held-${n}"]`)!;
  const sample = (phase: string) => {
    const { top } = api.container.getBoundingClientRect();
    // Its first few words: they are on screen from the start, live or sent.
    const walker = document.createTreeWalker(api.container, NodeFilter.SHOW_TEXT);
    const found: DOMRect[] = [];
    let reply: number | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      if (node.nodeValue!.startsWith('Can you check')) found.push(range.getBoundingClientRect());
      if (/^Reply line/.test(node.nodeValue!)) reply = range.getBoundingClientRect().bottom - top;
    }
    const narrator = api.container.querySelector('.narrator-bubble');
    samples.push({ phase, copies: found.length, words: found.length ? Math.round(found[0].top - top) : null, wordsEnd: found.length ? Math.round(found[0].bottom - top) : null,
      queue: Math.round(queued(0).getBoundingClientRect().top - top), reply,
      narrator: narrator ? Math.round(narrator.getBoundingClientRect().top - top) : null });
  };
  const phase = async (name: string, change: () => void, frames = 40) => { change(); for (let i = 0; i < frames; i++) { await painted(); sample(name); } };
  const shot = (label: string) => (window as unknown as { __shot?: (label: string) => Promise<void> }).__shot?.(`${scene.replaceAll(/\W+/g, '-')}-${label}`);
  try {
    useChatStore.getState().setMessages(bot, history);
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <Fixture bot={bot} dock={false} expose={(v) => { api = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    call('listening', { liveUserText: '', pendingSubmit: null, sendOnKeyword: false });
    if (scene === 'over a reply') { start('running', 'Do the long job.', START); stream('running', 12); }
    for (let n = 0; n < 2; n++) {
      const id = `${bot}-held-${n}`;
      if (scene === 'sent, tall queue') useQueuedFolds.getState().setOpen(id, true);
      const text = scene === 'sent, tall queue' ? Array.from({ length: 30 }, (_, i) => `Waiting line ${i}.`).join('\n\n') : `Waiting message ${n + 1} for the next turn.`;
      // The caller's own: messages from bots and the system wait in the queue dock (TASK-5029).
      useChatStore.getState().upsertMessage(bot, { id, role: 'user', content: text, timestamp: START + 10 + n, animate: false, author: canonicalMessageAuthor('user', USER) });
      handleInterBotDelivery({ _type: 'inter_bot_delivery', delivery_id: `delivery-${id}`, status: 'QUEUED', sender_bot_id: 'user', target_bot_id: bot, bot_id: bot,
        user_id: USER, user_message_id: id, ordinary_chat: true, attempt_count: 0, revision: 1, ts: START + 10 + n, wait_reason: { kind: 'live_call', gate: null } });
    }
    for (let i = 0; i < 40; i++) await painted();
    sample('waiting');
    await shot('1-waiting');
    const talking = scene === 'over a reply' ? 'streaming_text' : 'listening';
    await phase('speaking', () => call(talking, { liveUserText: WORDS }));
    await shot('2-speaking');
    if (scene === 'over a reply') {
      for (let n = 13; n < 18; n++) await phase('speaking', () => stream('running', n), 6);
      await shot('3-reply-grew');
    }
    if (scene === 'answered by Narrator') {
      await phase('answered', () => call('speaking_tts', { heardItems: [{ item: 'said', text: WORDS }],
        voiceLine: { id: `${bot}-line`, bot, text: 'Checking the lights now.', at: START + 61, answers: ['said'], over: false } }));
      await shot('3-answered');
      return samples;
    }
    if (scene === 'started over' || scene === 'over a reply') {
      await phase('cleared', () => call(talking, { liveUserText: '' }));
      if (scene === 'over a reply') samples.length = samples.findIndex((s) => s.phase === 'cleared'); // the sent copy waits for its row
      return samples;
    }
    // TASK-5047: the caller's other window sends one, which goes straight into the chat.
    if (scene === 'typed elsewhere') await phase('typed', () => start('typed', 'The garage is shut.', START + 50));
    await phase('review', () => call('review', { pendingSubmit: { text: WORDS, seconds: 3, deadline: Date.now() + 3000 } }));
    await shot('3-review');
    await phase('sending', () => call('waiting_llm', { pendingSubmit: null, sentMessageId: `${bot}-spoken` }));
    if (scene === 'typed elsewhere') await shot('3-sending');
    await phase('landed', () => start('spoken', WORDS, START + 60));
    await shot('4-sent');
    await phase('replying', () => { call('streaming_text', { liveUserText: '' }); stream('spoken', 2); });
    await shot('5-replying');
    return samples;
  } finally {
    flushSync(() => root.unmount());
    client.clear();
    host.remove();
    useVoiceCallControls.setState({ controls: calls.controls, liveUserText: calls.liveUserText, sentMessageId: calls.sentMessageId, pendingSubmit: calls.pendingSubmit, heardItems: calls.heardItems, voiceLine: calls.voiceLine, saidLines: calls.saidLines, sendOnKeyword: calls.sendOnKeyword });
    useChatStore.setState((s) => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; });
  }
}

export async function verifyCallWordsStay() {
  const checks = [];
  for (const scene of ['sent', 'typed elsewhere', 'sent, tall queue', 'started over', 'over a reply', 'answered by Narrator'] as Scene[]) {
    const samples = await run(scene);
    const said = samples.filter((s) => !['waiting', 'cleared'].includes(s.phase));
    const facts: Record<string, boolean> = {
      oneCopyThroughout: said.every((s) => s.copies === 1),
      queueStaysBelow: said.every((s) => s.words !== null && s.words < s.queue),
      wordsInView: said.every((s) => s.words !== null && s.words >= 0),
    };
    if (scene === 'over a reply') facts.belowTheReply = said.every((s) => s.reply !== null && s.words !== null && s.reply <= s.words);
    if (scene === 'answered by Narrator') {
      facts.answerBelowTheWords = samples.filter((s) => s.phase === 'answered').every((s) => s.narrator !== null && s.words! < s.narrator && s.narrator < s.queue);
    }
    if (scene === 'started over') {
      facts.wordsGone = samples.at(-1)!.copies === 0;
      facts.noGapLeft = samples.at(-1)!.queue === samples[0].queue;
    }
    const steps = samples.filter((s, i) => i === 0 || JSON.stringify(s) !== JSON.stringify(samples[i - 1]));
    const failed = Object.entries(facts).filter(([, ok]) => !ok).map(([fact]) => fact);
    checks.push({ name: failed.length ? `${scene} (not ${failed.join(', ')}; ${steps.map((s) => `${s.phase} words ${s.words} queue ${s.queue}`).join('; ')})` : scene, ok: !failed.length, steps });
  }
  return { ok: checks.every((c) => c.ok), checks };
}
