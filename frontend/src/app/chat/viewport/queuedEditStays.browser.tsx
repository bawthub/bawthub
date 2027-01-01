// TASK-4902 regression: typing in an open queued message never moves the chat.
// The box used to collapse for an instant to measure itself, which cut the page
// short and pulled the chat's scroll with it: a one-frame jump on every key.
// Real edits, and every painted frame after each: the chat moves only when the
// box changes height, and then in one step.
// Run: node scripts/browser-checks/run.mjs queued-edit-stays
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';
import { ChatStreamProvider } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { handleTurnStart } from '../commitServerOriginatedTurn';
import type { TurnStartEvent } from '../unifiedEventTypes';
import { queuedEditKey, useQueuedEdits } from '../queuedEdit';
import { Fixture, type Api } from './queuedRowsStay.browser';
import StandaloneComposer from '../StandaloneComposer';

const USER = 'fixture-user';
const START = Date.parse('2026-11-01T15:00:00Z') / 1000;
const TEXT = `${'The first paragraph is long enough to wrap onto another line. '.repeat(3).trim()}\n\n\n${'The second paragraph wraps as well, and then some more. '.repeat(4).trim()}\nOne more line\nand the last line`;
const history: Message[] = Array.from({ length: 12 }, (_, i) => ({ id: `edit-history-${i}`, role: i % 2 ? 'assistant' : 'user',
  content: `Earlier row ${i}.\n\n${'Existing content. '.repeat(16)}`, timestamp: START - 600 + i, animate: false }));
/** After the next paint: what the reader saw in that frame. */
const painted = () => new Promise<void>((done) => requestAnimationFrame(() => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); done(); };
  port2.postMessage(0);
}));

type Reader = 'at the bottom' | 'while a reply streams' | 'scrolled up a little';

async function edit(reader: Reader, fieldSizing: boolean) {
  const bot = `edit-fixture-${crypto.randomUUID()}`;
  const key = queuedEditKey(bot, USER);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  // A browser without field-sizing measures the box itself.
  const supports = CSS.supports.bind(CSS);
  const plain = document.createElement('style');
  if (!fieldSizing) {
    CSS.supports = ((property: string, value: string) => property !== 'field-sizing' && supports(property, value)) as typeof CSS.supports;
    plain.textContent = 'textarea { field-sizing: fixed !important; }';
    document.head.append(plain);
  }
  const settle = async (frames = 20) => { for (let i = 0; i < frames; i++) await painted(); };
  const root = createRoot(host);
  try {
    useChatStore.getState().setMessages(bot, history);
    let api!: Api;
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1"><Fixture bot={bot} dock={false} expose={(v) => { api = v; }} /></div>
        <StandaloneComposer selectedBot={bot} selectedUser={USER} showStreamingVoiceButton={false} />
      </div></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    await settle();
    const streams = reader === 'while a reply streams';
    let line = 12;
    const stream = () => useChatStore.getState().setPartialResponse(bot, `${bot}-running`, Array.from({ length: line }, (_, i) => `Reply line ${i}.`).join('\n\n'));
    if (streams) {
      handleTurnStart({ _type: 'turn_start', turn_id: `${bot}-turn`, trigger_message_id: `${bot}-running`, assistant_message_id: `${bot}-reply`, bot_id: bot,
        user_id: USER, role: 'user', content: 'Do the long job.', session_id: null, ts: START } as unknown as TurnStartEvent);
      stream();
      await settle();
    }
    useQueuedEdits.getState().put({ messageId: `${bot}-queued`, botId: bot, userId: USER, sessionId: null, original: TEXT, text: TEXT, attachments: [],
      place: { kind: 'steer', turnId: `${bot}-turn` }, phase: 'editing' });
    await settle();
    const pane = api.container;
    const editor = host.querySelector<HTMLElement>('[data-composer-column]')!;
    const box = editor.querySelector('textarea')!;
    if (box.value !== TEXT || document.activeElement !== box || box.selectionStart !== TEXT.length || pane.querySelector('textarea')) {
      throw new Error('Edit must open only in the normal composer with the cursor at the end');
    }
    if (reader === 'scrolled up a little') {
      pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -30, bubbles: true }));
      pane.scrollTop -= 30;
      await new Promise((done) => setTimeout(done, 600)); // the wheel's own intent window
      await settle();
    }
    // A reply growing above moves itself, so there the message's own foot is what must hold.
    const above = pane.querySelector<HTMLElement>('[data-msg-id="edit-history-11"]')!;
    const at = () => (streams ? editor.getBoundingClientRect().bottom : above.getBoundingClientRect().top);
    const lineHeight = parseFloat(getComputedStyle(box).lineHeight);
    const maxHeight = parseFloat(getComputedStyle(box).maxHeight);
    const startHeight = box.offsetHeight;

    const jumps: string[] = [];
    const heights = new Set<number>();
    let keys = 0;
    /** One edit as the browser makes it, then the frames it paints. */
    const press = async (name: string, change: () => void) => {
      const from = { at: at(), height: box.offsetHeight };
      change();
      if (streams && keys % 4 === 0) { line++; stream(); }
      const seen: number[] = [];
      for (let i = 0; i < 4; i++) { await painted(); seen.push(at()); }
      const resized = box.offsetHeight !== from.height;
      const path = resized && !streams ? seen : [from.at, ...seen];
      if (Math.max(...path) - Math.min(...path) > 1) jumps.push(`${name} ${keys}: ${[from.at, ...seen].map(Math.round).join(' ')} (box ${from.height} to ${box.offsetHeight})`);
      heights.add(box.offsetHeight);
      keys++;
    };
    const type = (text: string) => () => { document.execCommand('insertText', false, text); };
    const newLine = () => { document.execCommand('insertLineBreak'); };
    const backspace = () => { document.execCommand('delete'); };
    const deleteWord = () => {
      const end = box.selectionStart;
      box.setSelectionRange(box.value.slice(0, end).replace(/(\n|\s*\S+)$/, '').length, end);
      document.execCommand('delete');
    };
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
    for (let i = 0; i < 36; i++) await press('backspace', backspace);
    while (box.value.length && keys < 140) await press('delete word', deleteWord);
    const emptied = box.value === '';
    const smallest = box.offsetHeight;
    for (let i = 0; i < 9; i++) { await press('type', type(`line ${i}`)); await press('new line', newLine); }
    await settle();
    const grown = box.offsetHeight;

    // Words arriving while the caller talks: the box isn't focused, the newest stay in view.
    box.blur();
    for (let i = 0; i < 6; i++) useQueuedEdits.getState().patch(key, { text: `${useQueuedEdits.getState().edits[key].text} and these are more spoken words` });
    await settle();
    const { bottom } = editor.getBoundingClientRect();
    const facts = {
      neverJumps: jumps.length === 0,
      emptied,
      boxStartsFull: Math.abs(startHeight - maxHeight) <= 1,
      keepsOneLine: Math.abs(smallest - (lineHeight + 10)) <= 1.5,
      growsAgain: Math.abs(grown - maxHeight) <= 1 && heights.size > 2,
      newestSpokenInView: box.scrollTop + box.clientHeight >= box.scrollHeight - 1 && box.scrollTop > 0,
      sendInView: bottom <= host.getBoundingClientRect().bottom + 1,
    };
    const failed = Object.entries(facts).filter(([, ok]) => !ok).map(([fact]) => fact);
    const why = failed.length ? ` (not ${failed.join(', ')}; ${jumps.length} jumps in ${keys} edits: ${jumps.slice(0, 3).join('; ')}; box ${startHeight}, ${smallest}, ${grown})` : '';
    return { name: `${reader}${fieldSizing ? '' : ', no field-sizing'}${why}`, ok: !failed.length };
  } finally {
    root.unmount();
    host.remove();
    plain.remove();
    CSS.supports = supports;
    useQueuedEdits.getState().close(key);
  }
}

export async function verifyQueuedEditStays() {
  const checks = [];
  for (const fieldSizing of [true, false]) {
    for (const reader of ['at the bottom', 'while a reply streams', 'scrolled up a little'] as Reader[]) checks.push(await edit(reader, fieldSizing));
  }
  return { ok: checks.every((check) => check.ok), checks };
}
