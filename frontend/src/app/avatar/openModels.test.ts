import assert from "node:assert/strict";
import { test } from "node:test";
import { openForViewer, wantModel } from "./openModels";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A load whose download and parse finish when told to. */
function open(url: string, events: string[], name = url) {
  const read = Promise.withResolvers<Blob>(), parse = Promise.withResolvers<string>();
  const result = openForViewer(url, {
    read: (signal) => {
      events.push(`read ${name}`);
      signal.addEventListener("abort", () => read.reject(signal.reason));
      return read.promise;
    },
    parse: () => { events.push(`parse ${name}`); return parse.promise; },
    free: () => events.push(`free ${name}`),
    forget: () => events.push(`forget ${name}`),
  });
  result.catch(() => undefined);
  return { result, downloaded: () => read.resolve(new Blob()), parsed: () => parse.resolve(name) };
}

test("a model on screen is handed over and kept", async () => {
  const events: string[] = [], done = wantModel("a");
  const a = open("a", events);
  a.downloaded(); a.parsed();
  assert.equal(await a.result, "a");
  assert.deepEqual(events, ["read a", "parse a"]);
  done();
});

test("a viewer closed mid-load leaves nothing in memory", async () => {
  const events: string[] = [], done = wantModel("a");
  const a = open("a", events);
  a.downloaded(); await tick();
  done(); a.parsed();
  await assert.rejects(a.result, { name: "AbortError" });
  assert.deepEqual(events, ["read a", "parse a", "free a", "forget a"]);
});

test("coming back mid-load keeps the load already running", async () => {
  const events: string[] = [];
  wantModel("a")();
  const first = wantModel("a"), a = open("a", events);
  a.downloaded(); await tick();
  first();
  const back = wantModel("a");
  a.parsed();
  assert.equal(await a.result, "a");
  back();
});

test("another model waits until the one being given up is freed", async () => {
  const events: string[] = [], doneA = wantModel("a"), a = open("a", events);
  a.downloaded(); await tick();
  doneA();
  const doneB = wantModel("b"), b = open("b", events);
  b.downloaded(); b.parsed(); await tick();
  assert.deepEqual(events, ["read a", "parse a", "forget a"], "b has not started");
  a.parsed();
  assert.equal(await b.result, "b");
  assert.deepEqual(events.slice(3), ["free a", "read b", "parse b"]);
  doneB();
});

test("a download being given up stops at once, and Try again replaces a stuck load", async () => {
  const events: string[] = [], done = wantModel("a"), stuck = open("a", events, "stuck");
  await tick();
  const again = open("a", events, "again");
  again.downloaded(); again.parsed();
  assert.equal(await again.result, "again");
  await assert.rejects(stuck.result, { name: "AbortError" });
  assert.deepEqual(events, ["read stuck", "read again", "parse again"]);
  done();
});
