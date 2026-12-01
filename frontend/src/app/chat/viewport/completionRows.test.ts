import assert from 'node:assert/strict';
import test from 'node:test';
import { completionRows } from './completionRows';
import type { Message } from '../messageTypes';

const user: Message = { id: 'prompt', clientKey: 'local-prompt', role: 'user', content: 'hello', timestamp: 1 };
const reply: Message = { id: 'assistant', role: 'assistant', content: 'answer', timestamp: 2, replyToMessageId: user.id };

test('live → terminal → history keeps one prompt-owned reply slot, without store placeholders', () => {
  const messages = [user];
  const live = completionRows(messages, 0);
  const terminal = completionRows([user, reply], -1);
  const history = completionRows([user, { ...reply, id: 'persisted' }], -1);
  assert.equal(live[1].key, terminal[1].key);
  assert.equal(terminal[1].key, history[1].key);
  assert.equal(live[1].message.replyToMessageId, user.id);
  assert.equal(live[1].livePrompt, user);
  assert.equal(terminal[1].livePrompt, undefined);
  assert.deepEqual(messages, [user]);
});

test('legacy adjacency and optimistic prompt ids use the same reply slot', () => {
  const live = completionRows([user], 0);
  const persistedUser = { ...user, id: 'persisted-prompt' };
  const legacy = completionRows([persistedUser, { ...reply, replyToMessageId: undefined }], -1);
  assert.equal(live[1].key, legacy[1].key);
});

test('duplicate replies and duplicate ids remain distinct', () => {
  const rows = completionRows([user, reply, { ...reply }, { ...user }], -1);
  assert.equal(new Set(rows.map(row => row.key)).size, rows.length);
});

test('inter-bot arrival does not steal the active tail slot', () => {
  const intervening: Message = { id: 'relay', role: 'user', content: 'another author', timestamp: 2 };
  const live = completionRows([user, intervening], 0);
  assert.equal(live[2].livePrompt, user);
  const terminal = completionRows([user, intervening, reply], -1);
  assert.equal(live[2].key, terminal[2].key);
});

test('new turn appends only its own live slot and leaves prior reply keys stable', () => {
  const next = { ...user, id: 'next', clientKey: 'next-client' };
  const old = completionRows([user, reply], -1);
  const rows = completionRows([user, reply, next], 2);
  assert.deepEqual(rows.slice(0, 2).map(row => row.key), old.map(row => row.key));
  assert.equal(rows.filter(row => row.livePrompt).length, 1);
  assert.equal(rows[3].livePrompt, next);
});

test('no live row for an absent or non-user tail candidate', () => {
  assert.equal(completionRows([], -1).length, 0);
  assert.equal(completionRows([user, reply], 1).length, 2);
});
