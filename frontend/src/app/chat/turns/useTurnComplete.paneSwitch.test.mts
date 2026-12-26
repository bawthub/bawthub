// TASK-2767 (fixture by codex): turn completion waits for delivery proof, and
// the operator can switch panes meanwhile. Nothing may land in the new pane.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
const local = createRequire(import.meta.url);
const { Window } = local('happy-dom');
const React = local('react');
const { act } = React;
const { createRoot } = local('react-dom/client');
const { useTurnComplete } = local('./useTurnComplete.ts');
const { useChatStore } = local('../useChatStore.ts');
const { useChatBotState } = local('../useChatBotState.ts');
const { setCurrentDisplayedThread, __resetCurrentDisplayedThreadForTests } = local('../threads/currentDisplayedThread.ts');
const { openStreamDelivery, markStreamDelivered, closeStreamDelivery, resetDeliveredStreams } = local('../stream/deliveredStreams.ts');

const botA = 'pane-fixture-a';
const botB = 'pane-fixture-b';
const threadA = 'thread-a';
const threadB = 'thread-b';
const turn = 'turn-a';
const assistant = 'assistant-a';
const prompt = 'prompt-a';
const fixedTime = '2026-12-03T00:00:00Z';

async function fixture(t, { fetchHistory = async () => Response.json([]), originalThread = threadA } = {}) {
  const win = new Window();
  const globals = {
    window: win, document: win.document, CustomEvent: win.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: (callback) => { callback(0); return 0; },
  };
  const restoreGlobals = [];
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    restoreGlobals.push(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  const selectedBotRef = { current: botA };
  let settled = 0;
  const history = [];
  let activityClears = 0;
  let scrolls = 0;
  t.mock.method(globalThis, 'fetch', (url) => {
    history.push(new URL(String(url), 'http://localhost'));
    return fetchHistory();
  });
  resetDeliveredStreams();
  __resetCurrentDisplayedThreadForTests();
  useChatStore.setState({ bots: {}, activeTurnsByBot: {} });
  useChatStore.getState().setTurnMessageMapping(botA, turn, prompt);
  setCurrentDisplayedThread(botA, originalThread);
  const root = createRoot(win.document.createElement('div'));
  const host = win.document.createElement('div');
  const transcriptRoot = createRoot(host);
  t.after(async () => {
    try {
      await act(async () => { root.unmount(); transcriptRoot.unmount(); });
    } finally {
      restoreGlobals.forEach(restore => restore());
    }
  });

  function Transcript({ bot }) {
    const { messages } = useChatBotState(bot);
    return React.createElement('div', null, messages.map(m => React.createElement('p', { key: m.id }, m.content)));
  }

  function Probe() {
    useTurnComplete({
      selectedUser: 'fixture-user', selectedBotRef, pendingActivityByMessageId: {},
      isAgentBotRef: { current: false }, lastBackgroundSyncRef: { current: {} },
      chatStreamRef: { current: { getStreamsForBot: () => [] } },
      fetchToolActivity: async () => {}, setIsLoading: () => { settled++; },
      setPendingActivityByMessageId: () => { activityClears++; }, followBottom: () => { scrolls++; },
    });
    return null;
  }
  await act(async () => {
    root.render(React.createElement(Probe));
    transcriptRoot.render(React.createElement(Transcript, { bot: botA }));
  });
  function complete(partialText) {
    if (partialText) useChatStore.getState().setPartialResponse(botA, prompt, partialText);
    openStreamDelivery(botA, assistant);
    win.dispatchEvent(new win.CustomEvent('app:turn-complete', {
      detail: {
        _type: 'turn_complete', bot_id: botA, turn_id: turn, assistant_message_id: assistant, was_shown_running: true,
        session_id: threadA, status: 'completed', ts: 1,
      },
    }));
    assert.equal(settled, 1, 'the mounted completion handler reached its matched turn');
    assert.equal(history.length, 0, 'recovery must wait for the open stream');
  }
  function finish(proven) {
    if (proven) markStreamDelivered(botA, assistant, 'complete reply');
    closeStreamDelivery(botA, assistant);
  }
  async function switchPane(bot, thread) {
    await act(async () => {
      selectedBotRef.current = bot;
      setCurrentDisplayedThread(bot, thread);
      useChatStore.getState().setMessages(bot, [{ id: 'current', role: 'user', content: 'selected pane', timestamp: fixedTime }]);
      transcriptRoot.render(React.createElement(Transcript, { bot }));
    });
  }
  return { complete, finish, switchPane, history, host, assertUntouched() {
    assert.equal(activityClears, 0, 'do not clear activity in the newly selected pane');
    assert.equal(scrolls, 0, 'do not settle scroll in the newly selected pane');
    assert.equal(host.textContent, 'selected pane', 'do not inject messages into the newly selected transcript');
  } };
}

test('an unproven reply cannot reload the new bot after switching', async t => {
  const f = await fixture(t);
  f.complete('only bot A should keep this partial');
  await f.switchPane(botB, null);
  await act(async () => f.finish(false));
  assert.deepEqual(f.history, []);
  f.assertUntouched();
});

test('delivery proof cannot clear activity in a new thread for the same bot', async t => {
  const f = await fixture(t);
  f.complete();
  await f.switchPane(botA, threadB);
  await act(async () => f.finish(true));
  assert.deepEqual(f.history, []);
  f.assertUntouched();
});

test('an unproven reply cannot inject a fallback into a new thread for the same bot', async t => {
  const f = await fixture(t);
  f.complete('partial from the previous thread');
  await f.switchPane(botA, threadB);
  await act(async () => f.finish(false));
  assert.deepEqual(f.history, []);
  f.assertUntouched();
});

test('the turn-end history read keeps the reader\'s place in older pages', async t => {
  const row = (id, minute) => ({ id, role: 'user', content: id, timestamp: `2026-12-03T00:0${minute}:00Z` });
  const f = await fixture(t, { fetchHistory: async () => Response.json({ messages: [row('recent', 5), row('newest', 6)], has_more: true, oldest_timestamp: 1000 }) });
  await act(async () => {
    useChatStore.getState().setMessages(botA, [row('older', 1), row('recent', 5)]);
    useChatStore.getState().setPagination(botA, true, 100);
  });
  f.complete();
  await act(async () => f.finish(false));
  const { messages, hasMore, oldestTimestamp } = useChatStore.getState().getBotState(botA);
  assert.deepEqual(messages.map(m => m.id), ['older', 'recent', 'newest']);
  assert.deepEqual({ hasMore, oldestTimestamp }, { hasMore: true, oldestTimestamp: 100 });
});

test('a recovery response cannot merge into a new pane while it is in flight', async t => {
  let resolveHistory;
  const response = new Promise(resolve => { resolveHistory = resolve; });
  const f = await fixture(t, { fetchHistory: () => response, originalThread: null });
  f.complete();
  await act(async () => f.finish(false));
  assert.equal(f.history.length, 1);
  assert.equal(f.history[0].searchParams.get('botId'), botA);
  assert.equal(f.history[0].searchParams.get('session_id'), threadA);
  await f.switchPane(botA, threadA);
  await act(async () => resolveHistory(Response.json([{ id: 'late-recovery', role: 'assistant', content: 'stale recovery', timestamp: fixedTime }])));
  f.assertUntouched();
});
