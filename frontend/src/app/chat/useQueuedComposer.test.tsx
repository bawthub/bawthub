import '@/lib/testing/dom';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { useQueuedComposer } from './useQueuedComposer';
import { registerQueuedEditSender, useQueuedEdits } from './queuedEdit';
import { getChatDraft, useChatUiStore } from './useChatUiStore';

test('only the right composer edits a queued message and send restores the draft', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const bot = 'example-bot';
  const sends: string[] = [];
  const commands: string[] = [];
  const off = registerQueuedEditSender(bot, async text => { sends.push(text); });
  let active!: ReturnType<typeof useQueuedComposer>;
  function Bar({ side = false, thread = null }: { side?: boolean; thread?: string | null }) {
    const field = useRef<HTMLTextAreaElement>(null);
    active = useQueuedComposer(bot, 'sample', thread, bot, side, field, (text, options) => {
      assert.ok(text);
      commands.push(text);
      return !!options?.confirm;
    });
    return <textarea ref={field} value={active.inputValue} onChange={e => active.setInputValue(e.target.value)} />;
  }
  try {
    useChatUiStore.getState().setDraft(bot, 'untouched');
    useQueuedEdits.getState().put({ botId: bot, userId: 'sample', messageId: 'one', text: 'first', original: 'first', sessionId: null, attachments: [], phase: 'editing', place: { kind: 'steer', turnId: 'running' } });
    act(() => root.render(<Bar side />));
    assert.equal(active.inputValue, 'untouched');
    act(() => root.render(<Bar thread="other" />));
    assert.equal(active.inputValue, 'untouched');
    act(() => root.render(<Bar />));
    const field = host.querySelector('textarea')!;
    assert.ok(document.activeElement === field);
    assert.equal(field.selectionStart, 'first'.length);
    act(() => active.setInputValue('revised'));
    assert.equal(getChatDraft(bot), 'untouched');
    assert.equal(await active.handleSend('/new', { confirm: true }), true);
    assert.equal(await active.handleSend('Show me around', { confirm: true }), true);
    assert.deepEqual(commands, ['/new', 'Show me around']);
    assert.equal(active.readDraft(), 'revised');
    assert.deepEqual(sends, []);
    const delayed = active.handleSend;
    await act(async () => { await delayed(); });
    assert.equal(field.value, 'untouched');
    assert.equal(await delayed(), false);
    assert.deepEqual(sends, ['revised']);
  } finally {
    act(() => root.unmount());
    host.remove();
    off();
    useQueuedEdits.setState({ edits: {} });
    useChatUiStore.getState().setDraft(bot, '');
  }
});
