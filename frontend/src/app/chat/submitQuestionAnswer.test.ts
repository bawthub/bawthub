import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";

import { answerBySpeech, submitQuestionAnswer } from "./submitQuestionAnswer";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function respond(data: unknown, status = 200) {
  const fetchMock = mock.fn(async (...args: [string, RequestInit?]) => {
    void args;
    return new Response(JSON.stringify(data), { status });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function stream() {
  const startStream = mock.fn(async () => {});
  return { startStream, chatStream: { startStream } as never };
}

test("a dismissal sends dismiss without responses and starts no stream", async () => {
  const fetchMock = respond({ ok: true, live: true });
  const { startStream, chatStream } = stream();
  const out = await submitQuestionAnswer({
    questionId: "q 1", botId: "b", userId: "u", responses: [], dismiss: true, chatStream });
  const [url, init] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "/api/chat/questions/q%201/answer");
  assert.deepEqual(JSON.parse(String(init?.body)), { botId: "b", userId: "u", dismiss: true });
  assert.equal(startStream.mock.callCount(), 0);
  assert.equal(out.answer, null);
});

test("a deferred answer starts the continuation turn", async () => {
  respond({ ok: true, live: false, continuation_prompt: "User answered: A", parent_turn_id: "t1" });
  const { startStream, chatStream } = stream();
  const responses = [{ question_id: "Q", selected: ["A"] }];
  const out = await submitQuestionAnswer({
    questionId: "q1", botId: "b", userId: "u", responses, dismiss: false, chatStream });
  assert.equal(startStream.mock.callCount(), 1);
  const [args] = startStream.mock.calls[0].arguments as unknown as [{ parentTurnId: string; answeredQuestionId: string }];
  assert.equal(args.parentTurnId, "t1");
  assert.equal(args.answeredQuestionId, "q1");
  assert.equal(out.answer, "User answered: A");
});

test("the continuation turn carries the user and bot authors from the first frame", async () => {
  respond({ ok: true, live: false, continuation_prompt: "User answered: A", parent_turn_id: "t1" });
  const { startStream, chatStream } = stream();
  await submitQuestionAnswer({
    questionId: "q1", botId: "Helper", userId: "Viewer", responses: [], dismiss: false, chatStream });
  const [args] = startStream.mock.calls[0].arguments as unknown as [{
    userMessage: { author?: { entityType: string; entityId: string; status: string } };
    assistantAuthor?: { entityType: string; entityId: string };
  }];
  assert.equal(args.userMessage.author?.entityType, "user");
  assert.equal(args.userMessage.author?.entityId, "viewer");
  assert.equal(args.userMessage.author?.status, "canonical");
  assert.equal(args.assistantAuthor?.entityType, "bot");
  assert.equal(args.assistantAuthor?.entityId, "helper");
});

test("a live answer continues the held turn without a new stream", async () => {
  respond({ ok: true, live: true, answer: "A", continuation_prompt: "User answered: A" });
  const { startStream, chatStream } = stream();
  await submitQuestionAnswer({
    questionId: "q1", botId: "b", userId: "u", responses: [], dismiss: false, chatStream });
  assert.equal(startStream.mock.callCount(), 0);
});

test("a failed request throws the server detail", async () => {
  respond({ ok: false, detail: "question expired" }, 409);
  const { chatStream } = stream();
  await assert.rejects(
    submitQuestionAnswer({ questionId: "q1", botId: "b", userId: "u", responses: [], dismiss: false, chatStream }),
    /question expired/,
  );
});

test("a spoken reply that names an option answers through the server matcher (TASK-3268)", async () => {
  const fetchMock = respond({ answered: true, label: "No", question_id: "q1",
    result: { ok: true, live: false, continuation_prompt: "User answered: No", parent_turn_id: "t1" } });
  const { startStream, chatStream } = stream();
  const hit = await answerBySpeech({ botId: "b", userId: "u", questionId: "q1", text: "the second one", chatStream });
  const [url, init] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "/api/chat/questions/answer-spoken");
  assert.deepEqual(JSON.parse(String(init?.body)), { botId: "b", userId: "u", questionId: "q1", text: "the second one" });
  assert.deepEqual(hit, { questionId: "q1", label: "No", answer: "User answered: No" });
  assert.equal(startStream.mock.callCount(), 1);
});

test("a spoken reply that names no option is sent as a message", async () => {
  respond({ answered: false, question_id: "q1" });
  const { startStream, chatStream } = stream();
  assert.equal(await answerBySpeech({ botId: "b", userId: "u", questionId: "q1", text: "hmm, why?", chatStream }), null);
  assert.equal(startStream.mock.callCount(), 0);
});

test("a spoken reply that loses to a tap keeps the tap's answer", async () => {
  respond({ answered: true, already_answered: true, question_id: "q1",
    result: { ok: true, already_answered: true, continuation_prompt: "" } });
  const { startStream, chatStream } = stream();
  const hit = await answerBySpeech({ botId: "b", userId: "u", questionId: "q1", text: "yes", chatStream });
  assert.deepEqual(hit, { questionId: "q1", label: null, answer: null });
  assert.equal(startStream.mock.callCount(), 0);
});
