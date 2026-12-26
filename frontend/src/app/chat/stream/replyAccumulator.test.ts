import assert from "node:assert/strict";
import test from "node:test";
import { ReplyAccumulator } from "./replyAccumulator";
import { createSseDataReader } from "./sseData";

test("text after a tool call starts a paragraph in plain chat only", () => {
  const plain = new ReplyAccumulator(false);
  plain.addContent("One");
  plain.endThought();
  plain.addContent("Two");
  assert.equal(plain.content, "One\n\nTwo");
  assert.equal(plain.toolOffset(6), 8, "a server offset doesn't count the break added here");
  assert.equal(plain.toolOffset(undefined), 8);

  const agent = new ReplyAccumulator(true);
  agent.addContent("One");
  agent.endThought();
  agent.addContent("Two");
  assert.equal(agent.content, "OneTwo");
  assert.equal(agent.toolOffset(3), 3);
});

test("reasoning opens a new run once text or a tool comes in between", () => {
  const reply = new ReplyAccumulator(true);
  reply.addReasoning("a");
  reply.addReasoning("b");
  reply.noteToolCalls([{ id: "t1" }]);
  reply.noteToolCalls([{ id: "t1" }]);
  reply.addReasoning("c");
  reply.addContent("hi");
  reply.addReasoning("d");
  const snapshot = reply.takePending();
  assert.equal(snapshot?.content, "hi");
  assert.equal(snapshot?.reasoning, "abcd");
  assert.deepEqual(snapshot?.reasoningSegments, [
    { offset: 0, text: "ab", tools: 0 }, { offset: 0, text: "c", tools: 1 }, { offset: 2, text: "d", tools: 1 },
  ]);
  assert.equal(reply.takePending(), null);
  reply.addReasoning("e");
  assert.equal(snapshot?.reasoningSegments?.[2].text, "d", "a snapshot already handed over doesn't change");
  assert.equal(reply.takePending()?.content, undefined);
});

test("a data line or character split across chunks is read once, whole", () => {
  const read = createSseDataReader();
  const bytes = new TextEncoder().encode(': ping\n\ndata: {"a":"é"}\r\n\ndata: [DONE]\n');
  const cut = bytes.indexOf(0xc3) + 1;
  assert.deepEqual(read(bytes.slice(0, cut)), []);
  assert.deepEqual(read(bytes.slice(cut)), ['{"a":"é"}', "[DONE]"]);
});
