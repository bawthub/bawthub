import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { Window } from "happy-dom";
import { resetShellInfoForTests } from "@/lib/nativeShell";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { answerOutsideAi, askOutsideAi, connectOutsideAi, mayRequest, outsideAiAllowed, stopAllowingOutsideAi, useOutsideAi } from "./outsideAi";

/** TASK-4766: the iPhone app sends nothing before the person allows the outside AI companies. */
const window = new Window({ url: "http://localhost/chat/nova" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
});
const page = window as unknown as { Capacitor?: unknown };

const ONE = { id: "one", name: "Company One", bots: ["Olive"], uses: [] };
const TWO = { id: "two", name: "Company Two", bots: [], uses: ["chat summaries"] };
let capabilities: string[];
let answer: () => Response;
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const asking = () => useOutsideAi.getState().asking;

beforeEach(() => {
  resetShellInfoForTests();
  window.localStorage.clear();
  capabilities = ["outsideAi"];
  answer = () => Response.json({ companies: [ONE] });
  page.Capacitor = { nativePromise: async () => ({ capabilities }), addListener: () => ({ remove() {} }) };
  globalThis.fetch = (async () => answer()) as typeof fetch;
  answerOutsideAi(false);
  useOutsideAi.setState({ applies: null, companies: null, allowed: [], asking: false });
});

test("a browser, an older app and an older server never ask", async () => {
  page.Capacitor = undefined;
  assert.equal(await askOutsideAi(), true);
  page.Capacitor = { nativePromise: async () => ({ capabilities: [] }), addListener: () => ({ remove() {} }) };
  assert.equal(await askOutsideAi(), true);

  resetShellInfoForTests();
  capabilities = ["outsideAi"];
  useOutsideAi.setState({ applies: null });
  answer = () => Response.json({ error: "Not found" }, { status: 404 });
  assert.equal(await askOutsideAi(), true);
  assert.equal(asking(), false);
});

test("a server that uses no outside AI is never asked about", async () => {
  answer = () => Response.json({ companies: [] });
  assert.equal(await askOutsideAi(), true);
  assert.equal(asking(), false);
});

test("Allow lets everyone waiting go on, and is kept", async () => {
  const first = askOutsideAi();
  const second = askOutsideAi();
  await settle();
  assert.equal(asking(), true);
  answerOutsideAi(true, [ONE]);
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(window.localStorage.getItem(DEVICE_PREF_KEYS.outsideAi), '["one"]');
  assert.equal(await askOutsideAi(), true);
});

test("Not now sends nothing and asks again next time", async () => {
  const sent = askOutsideAi();
  await settle();
  answerOutsideAi(false);
  assert.equal(await sent, false);
  assert.equal(window.localStorage.getItem(DEVICE_PREF_KEYS.outsideAi), null);
  const next = askOutsideAi();
  await settle();
  assert.equal(asking(), true);
  answerOutsideAi(false);
  assert.equal(await next, false);
});

test("a list that can't be read sends nothing", async () => {
  answer = () => Response.json({ error: "down" }, { status: 503 });
  assert.equal(await askOutsideAi(), false);
  answer = () => Response.json({ companies: [{ id: "one" }] });
  assert.equal(await askOutsideAi(), false, "a company without a name can't be agreed to");
});

test("a company added later asks again, also while the question is up", async (t) => {
  t.after(connectOutsideAi());
  await settle();
  const changed = (companies: object[]) => {
    answer = () => Response.json({ companies });
    window.dispatchEvent(new window.CustomEvent("app:outside-ai-changed", { detail: { _type: "outside_ai_changed", companies } }) as never);
  };
  const sent = askOutsideAi();
  await settle();
  changed([ONE, TWO]);
  answerOutsideAi(true, [ONE]); // what was on screen at the tap
  assert.equal(asking(), true);
  answerOutsideAi(true, [ONE, TWO]);
  assert.equal(await sent, true);

  changed([ONE, TWO, { ...TWO, id: "three", name: "Company Three" }]);
  const later = askOutsideAi();
  await settle();
  assert.equal(asking(), true);
  changed([ONE, TWO]); // removed again: nothing left to ask
  assert.equal(await later, true);
});

test("after a reconnect the old list no longer counts until it is read again", async (t) => {
  answer = () => Response.json({ companies: [] });
  t.after(connectOutsideAi());
  await settle();
  assert.equal(await askOutsideAi(), true, "nothing to ask about");

  const reconnect = () => window.dispatchEvent(new window.CustomEvent("app:resync", { detail: { reason: "reconnect", gapMs: 0 } }) as never);
  answer = () => Response.json({ error: "down" }, { status: 503 });
  reconnect();
  await settle();
  assert.equal(await askOutsideAi(), false, "a company may have been added meanwhile");

  answer = () => Response.json({ companies: [ONE] });
  const sent = askOutsideAi();
  await settle();
  assert.equal(asking(), true);

  // Allowed while the list is unknown again: it counts once the list is back.
  answer = () => Response.json({ error: "down" }, { status: 503 });
  reconnect();
  await settle();
  answer = () => Response.json({ companies: [ONE] });
  answerOutsideAi(true, [ONE]);
  assert.equal(asking(), true);
  assert.equal(await sent, true);
  assert.equal(asking(), false);
});

test("a company added while the page heard nothing is asked about before anything leaves", async (t) => {
  answer = () => Response.json({ companies: [] });
  t.after(connectOutsideAi());
  await settle();
  answer = () => Response.json({ companies: [ONE] }); // no event, no resync: the stream is gone
  const sent = mayRequest("POST", "/api/chat");
  await settle();
  assert.equal(asking(), true);
  answerOutsideAi(false);
  assert.equal(await sent, false);

  useOutsideAi.setState({ companies: [] });
  let called = false;
  assert.equal(outsideAiAllowed(() => { called = true; }), false);
  await settle();
  assert.equal(asking(), true);
  answerOutsideAi(false);
  await settle();
  assert.equal(called, false);

  useOutsideAi.setState({ companies: [] });
  answer = () => Response.json({ error: "down" }, { status: 503 });
  assert.equal(await mayRequest("POST", "/api/chat"), false, "can't be checked: nothing leaves");
});

test("a list asked for before a reconnect is read again", async (t) => {
  t.after(connectOutsideAi());
  await settle();
  const answers: Array<(r: Response) => void> = [];
  globalThis.fetch = (() => new Promise<Response>((resolve) => { answers.push(resolve); })) as typeof fetch;
  const reconnect = () => window.dispatchEvent(new window.CustomEvent("app:resync", { detail: { reason: "reconnect", gapMs: 0 } }) as never);
  reconnect();
  await settle();
  reconnect();
  answers[0](Response.json({ companies: [] }));
  await settle();
  assert.equal(useOutsideAi.getState().applies, null, "the old answer doesn't count");
  answers[1](Response.json({ companies: [ONE] }));
  await settle();
  assert.deepEqual(useOutsideAi.getState().companies, [ONE]);
});

test("a button goes on by itself after Allow, and not after Not now", async () => {
  let ran = 0;
  assert.equal(outsideAiAllowed(() => { ran += 1; }), false);
  await settle();
  answerOutsideAi(false);
  await settle();
  assert.equal(ran, 0);
  assert.equal(outsideAiAllowed(() => { ran += 1; }), false);
  await settle();
  answerOutsideAi(true, [ONE]);
  await settle();
  assert.equal(ran, 1);
  outsideAiAllowed(() => { ran += 1; });
  outsideAiAllowed(() => { ran += 1; });
  await settle();
  assert.equal(ran, 2, "already allowed: no question, and a double tap counts once");
  stopAllowingOutsideAi();
  assert.equal(outsideAiAllowed(() => {}), false);
  await settle();
});

test("only requests that carry someone's words wait for the answer", async () => {
  for (const [method, path] of [["GET", "/api/chat"], ["POST", "/api/preferences"], ["DELETE", "/api/chat/uploads/x"], ["POST", null]] as const) {
    assert.equal(await mayRequest(method, path), true, `${method} ${path}`);
  }
  assert.equal(asking(), false);
  for (const path of ["/api/chat", "/api/chat/steer", "/api/uploads", "/api/tasks/tasks/T-1", "/api/media/generations"]) {
    const may = mayRequest("POST", path);
    await settle();
    assert.equal(asking(), true, path);
    answerOutsideAi(false);
    assert.equal(await may, false, path);
  }
});
