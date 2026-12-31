import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import React, { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { PAGE_LEFT_MS, pageSender, type PageHandoff } from "@/lib/pageHandoff";
import PageHandoffCard from "./PageHandoffCard";
import { handedPage } from "./toolResults/browserResults";

const CHECK = { x: 0.1, y: 0.4, width: 0.7, height: 0.2, shape: 2 };
const page: PageHandoff = { id: "a".repeat(32), site: "shop.example", why: "read the order", url: "https://shop.example/check", check: CHECK };
const view = { type: "view", picture: "QUJD", note: null, stuck: false, check: CHECK };

class Source {
  static all: Source[] = [];
  readyState = 1;
  onerror: (() => void) | null = null;
  private heard?: (event: { data: string }) => void;
  constructor(readonly url: string) { Source.all.push(this); }
  addEventListener(_type: string, listener: (event: { data: string }) => void) { this.heard = listener; }
  close() { this.readyState = 2; }
  say(message: object) { return act(async () => this.heard?.({ data: JSON.stringify(message) })); }
}
Object.defineProperties(globalThis, {
  EventSource: { configurable: true, value: Source },
  location: { configurable: true, value: new URL("https://example.test/chat") },
});

beforeEach(() => { Source.all = []; });

const button = (label: string) => [...document.querySelectorAll("button")].find((el) => el.textContent === label || el.getAttribute("aria-label") === label);
const press = (label: string) => act(async () => button(label)!.click());

let opened = 0;
async function open(t: test.TestContext, status = 200) {
  const id = String(++opened).padStart(32, "0"); // what is known of a page outlives its card
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const posts: [path: string, body: unknown][] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    posts.push([url.split("/").pop()!, JSON.parse(String(init.body))]);
    return Response.json({}, { status });
  });
  const show = () => mountTest(<MemoryRouter><PageHandoffCard page={{ ...page, id }} /></MemoryRouter>);
  return { ...await show(), posts, id, show, stream: Source.all[0] };
}

test("the card shows just the check, says how it ended, and leaves no picture", async (t) => {
  const { host, id, stream } = await open(t);
  assert.equal(stream.url, `/api/page-handoffs/${id}/live`);
  assert.match(host.textContent!, /shop\.example needs a human check to read the order\./);
  await stream.say({ type: "state", state: "waiting" });
  await stream.say(view);
  const picture = host.querySelector("img")!;
  assert.equal(picture.getAttribute("src"), "data:image/jpeg;base64,QUJD");
  assert.equal(picture.style.transform, "translate(-10%, -40%)");
  assert.ok(!button("Done"));
  await stream.say({ ...view, stuck: true });
  assert.match(host.textContent!, /shop\.example didn’t accept the check here/);
  assert.equal(host.querySelector("a")!.getAttribute("href"), page.url);
  assert.ok(!host.querySelector("img"));
  await stream.say({ ...view, picture: null, note: "Another window is on top." });
  assert.ok(!host.querySelector("img"));
  assert.match(host.textContent!, /Another window is on top/);
  await stream.say({ type: "state", state: "cleared" });
  assert.equal(host.textContent, "Check cleared. I can continue.");
  assert.equal(stream.readyState, 2);
});

test("without a known place for the check, a small picture opens the whole page", async (t) => {
  const { host, posts, stream } = await open(t);
  await stream.say({ ...view, check: null });
  const small = host.querySelector("button")!;
  assert.equal(small.textContent, "Full screen");
  await act(async () => small.click());
  assert.deepEqual(posts, [], "opening it is no tap on the page");
  assert.ok(document.querySelector('[role="dialog"] img'));
});

test("done, cancel and a lost connection", async (t) => {
  const { host, posts, stream } = await open(t);
  await press("Full screen");
  await press("Done");
  assert.deepEqual(posts, [["end", { state: "done" }]]);
  assert.equal(button("Cancel")!.disabled, true);
  await act(async () => { stream.close(); stream.onerror!(); });
  assert.match(host.textContent!, /Can’t show the page/);
  await press("Show it again");
  assert.equal(Source.all.length, 2);
});

test("full screen shows the same live page, and closes when the page is over", async (t) => {
  const { host, stream } = await open(t);
  await stream.say(view);
  await press("Full screen");
  const dialog = document.querySelector('[role="dialog"]')!;
  assert.ok(dialog.querySelector("img"));
  assert.ok(!host.querySelector("img"), "one picture takes the taps");
  assert.equal(Source.all.length, 1);
  await stream.say({ type: "state", state: "cleared" });
  assert.ok(!document.querySelector('[role="dialog"]'));
});

test("a card taken out and put back has the page as it was, over the same stream", async (t) => {
  const { host, unmount, show, stream } = await open(t);
  await stream.say({ ...view, note: "Another window is on top." });
  const shown = host.innerHTML;
  await unmount();
  t.mock.timers.tick(PAGE_LEFT_MS - 1);
  let again = await show();
  assert.equal(again.host.innerHTML, shown);
  t.mock.timers.tick(PAGE_LEFT_MS);
  assert.deepEqual([Source.all.length, stream.readyState], [1, 1], "it stays open while it shows");
  // Gone for good: nobody watches the page, so its pictures stop.
  await again.unmount();
  t.mock.timers.tick(PAGE_LEFT_MS);
  assert.equal(stream.readyState, 2);
  again = await show();
  assert.equal(Source.all.length, 2);
  assert.match(again.host.querySelector("img")!.className, /opacity-60/, "the old picture takes no taps");
  await Source.all[1].say({ type: "state", state: "cleared" });
  await again.unmount();
  again = await show();
  assert.equal(again.host.textContent, "Check cleared. I can continue.");
  assert.equal(Source.all.length, 2, "a page that is over isn't asked for again");
});

test("input goes out in order, one request at a time; a failure drops what followed it", async (t) => {
  const posts: unknown[][] = [];
  let answer!: (status: number) => void;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    posts.push((JSON.parse(String(init.body)) as { events: unknown[] }).events);
    return Response.json({}, { status: await new Promise<number>((resolve) => { answer = resolve; }) });
  });
  const results: boolean[] = [];
  const send = pageSender(page.id, (failed) => results.push(failed));
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const key = { type: "key", key: "Enter" } as const;
  send(key); send(key); send(key);
  assert.deepEqual(posts.map((events) => events.length), [1]);
  answer(200); await settle();
  assert.deepEqual(posts.map((events) => events.length), [1, 2]);
  send(key);
  answer(503); await settle();
  assert.deepEqual([posts.length, results], [2, [false, true]]);
  send(key);
  assert.equal(posts.length, 3);
  answer(410); await settle();
  assert.deepEqual(results, [false, true, false], "over is not a failure: the stream says how it ended");
});

test("only a handoff that can still be open is one", () => {
  const call = (until: number, action = "handoff", check: unknown = CHECK) => ({
    name: "mcp__bawthub__web_browse", status: "completed", arguments: { action, text: "read the order" },
    result: [{ type: "text", text: JSON.stringify({ untrusted_content: true, data: JSON.stringify({ handoff: { ...page, check, until } }) }) }],
  });
  const now = Date.now() / 1000;
  assert.deepEqual(handedPage(call(now + 60)), page);
  assert.equal(handedPage(call(now + 60, "handoff", { x: "1" }))!.check, null);
  assert.equal(handedPage(call(now - 1)), null);
  assert.equal(handedPage(call(now + 60, "open")), null);
  assert.equal(handedPage({ ...call(now + 60), status: "pending" }), null);
});
