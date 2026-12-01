import assert from 'node:assert/strict';
import test from 'node:test';
import { setLockedReader, hasLockedReader } from './lockedReaders';
import { turnScrollKeys } from './turnScrollKeys';
import { useChatStore, type Message } from '../useChatStore';
const message = (i: number): Message => ({ id: `reader-${i}`, role: i % 2 ? 'assistant' : 'user', content: `unique reader content ${i}`, timestamp: 1_700_000_000_000 + i * 1000 });

test('turn scroll key survives live→terminal and local→server reconciliation', () => {
  const live: Message = { ...message(0), id: 'local-user', clientKey: 'stable-user' };
  const user = { ...live, id: 'canonical-user' };
  const reply: Message = { ...message(1), replyToMessageId: user.id };
  assert.equal(turnScrollKeys([live])[0].key, turnScrollKeys([user, reply])[1].liveAlias);
  assert.equal(turnScrollKeys([user, reply])[1].key, reply.id);
});
test('explicit reply identity beats concurrent/interruption adjacency', () => {
  const first = message(0);
  const second = message(2);
  const reply = { ...message(3), replyToMessageId: first.id };
  assert.deepEqual(turnScrollKeys([first, second, reply]), [{ key: `live:${first.id}` }, { key: `live:${second.id}` }, { key: reply.id, liveAlias: `live:${first.id}` }]);
});
test('legacy adjacent reply and standalone assistant still have keys', () => {
  assert.deepEqual(turnScrollKeys([message(0), message(1), message(3)]), [{ key: 'live:reader-0' }, { key: 'reader-1', liveAlias: 'live:reader-0' }, { key: 'reader-3', liveAlias: undefined }]);
});
test('shared-trigger replies have distinct durable anchor keys', () => {
  const user = message(0);
  const replies = [1, 3].map(i => ({ ...message(i), replyToMessageId: user.id }));
  const keys = turnScrollKeys([user, ...replies]);
  assert.notEqual(keys[1].key, keys[2].key);
  assert.equal(keys[1].liveAlias, keys[2].liveAlias);
});
test('split panes release only their own retention lease', () => {
  const a = {}, b = {};
  setLockedReader('split-reader-test', a, true);
  setLockedReader('split-reader-test', b, true);
  setLockedReader('split-reader-test', a, false);
  assert.equal(hasLockedReader('split-reader-test'), true);
  setLockedReader('split-reader-test', b, false);
  assert.equal(hasLockedReader('split-reader-test'), false);
});
for (const action of ['upsertMessage', 'appendMessages', 'setMessages'] as const) {
  test(`locked reader survives completion eviction via ${action}; decay resumes after release`, () => {
    const bot = `reader-decay-${action}`;
    const owner = {};
    const store = useChatStore.getState();
    const messages = Array.from({ length: 200 }, (_, i) => message(i));
    store.setMessages(bot, messages);
    setLockedReader(bot, owner, true);
    try {
      if (action === 'upsertMessage') store.upsertMessage(bot, message(200));
      if (action === 'appendMessages') store.appendMessages(bot, [message(200)]);
      if (action === 'setMessages') store.setMessages(bot, [...messages, message(200)]);
      assert.equal(useChatStore.getState().getBotState(bot).messages.length, 201);
      assert.equal(useChatStore.getState().getBotState(bot).messages[0].id, messages[0].id);
    } finally { setLockedReader(bot, owner, false); }
    store.upsertMessage(bot, message(201));
    assert.equal(useChatStore.getState().getBotState(bot).messages.length, 150);
    store.clearMessages(bot);
  });
}
