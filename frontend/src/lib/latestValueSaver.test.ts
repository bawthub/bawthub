import assert from "node:assert/strict";
import test from "node:test";

import { createLatestValueSaver } from "./latestValueSaver";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function rig() {
  const requests: Array<{ value: string; done: ReturnType<typeof deferred<string>> }> = [];
  const saved: string[] = [];
  const errors: unknown[] = [];
  const saver = createLatestValueSaver<string, string>({
    delayMs: 0,
    save: (_key, value) => { const done = deferred<string>(); requests.push({ value, done }); return done.promise; },
    onSaved: (_key, _value, result) => saved.push(result),
    onError: (_key, error) => errors.push(error),
  });
  return { saver, requests, saved, errors };
}

test("an edit during a running save waits for it and only the newest value is reported", async () => {
  const { saver, requests, saved } = rig();
  saver.change("caid:color", "red");
  await tick();
  saver.change("caid:color", "blue");
  await tick();
  assert.deepEqual(requests.map((r) => r.value), ["red"], "blue must not overlap red");

  requests[0].done.resolve("red");
  await tick();
  assert.deepEqual(saved, [], "the superseded red result is not reported");
  assert.deepEqual(requests.map((r) => r.value), ["red", "blue"]);

  requests[1].done.resolve("blue");
  await tick();
  assert.deepEqual(saved, ["blue"]);
});

test("a failed older save does not report an error when a newer value is pending", async () => {
  const { saver, requests, saved, errors } = rig();
  saver.change("k", "a");
  await tick();
  saver.change("k", "b");
  await tick();
  requests[0].done.reject(new Error("boom"));
  await tick();
  assert.deepEqual(errors, []);
  requests[1].done.resolve("b");
  await tick();
  assert.deepEqual(saved, ["b"]);
});

test("flushAll sends pending edits immediately", async () => {
  const requests: string[] = [];
  const saver = createLatestValueSaver<string, string>({
    delayMs: 60_000, save: async (_k, v) => { requests.push(v); return v; }, onSaved: () => {}, onError: () => {},
  });
  saver.change("k", "x");
  saver.flushAll();
  assert.deepEqual(requests, ["x"]);
});
