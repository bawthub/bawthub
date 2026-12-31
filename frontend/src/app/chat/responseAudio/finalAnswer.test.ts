import assert from "node:assert/strict";
import test, { after } from "node:test";
import { Window } from "happy-dom";
import type { ToolActivityCall } from "../activity/agentActivity";
import { buildTurnModel } from "../turnModel";
import { answerStart, finalAnswer } from "./finalAnswer";
import { placeOf, readWords, textFrom, wordAt } from "./replyText";
import { captureLiveFrame, endBubbleSpeech, playResponseAudio, replyAudio, resetResponseAudioForTests, setLiveSpeech, startBubbleSpeech, applyResponseAudioEvent, useResponseAudio } from "./responseAudioStore";

class FakeAudio extends EventTarget {
  static last: FakeAudio;
  src = ""; currentTime = 0; duration = NaN; paused = true; preload = ""; muted = false;
  constructor() { super(); FakeAudio.last = this; }
  play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
  pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
}
const win = new Window();
Object.assign(globalThis, { Audio: FakeAudio, Element: win.Element, Text: win.Text, NodeFilter: win.NodeFilter, document: win.document });
after(() => { resetResponseAudioForTests(); return win.happyDOM.abort(); });

const call = (textOffset: number, index: number) => ({ key: `c${index}`, name: "Bash", textOffset, index } as unknown as ToolActivityCall);
const lines = ["Checking the first log.", "Now the second one.", "The disk was full. I freed some space."];
const content = lines.join("\n\n");
const at = (n: number) => lines.slice(0, n).join("\n\n").length;
const answerOf = (text: string, calls: ToolActivityCall[]) => finalAnswer(buildTurnModel({ content: text, calls, streaming: false }).items);
const spoken = lines.join(" ").split(" ").map((text, i) => ({ text, at: i }));

test("the answer is the text after the last step", () => {
  const answer = answerOf(content, [call(at(1), 0), call(at(2), 1)]);
  assert.equal(answer.text.trim(), lines[2]);
  assert.equal(answer.bubble, 2);
  assert.equal(answerOf(content, []).text, content, "no steps: all of it");
  const ended = answerOf(content, [call(at(1), 0), call(content.length, 1)]);
  assert.equal(ended.bubble, 1, "nothing after the last step: the last text there is");
  assert.match(ended.text, /Now the second one[^]*space\.$/);
});

test("a recording of the whole reply starts at the answer, by its words or its length", () => {
  const answer = answerOf(content, [call(at(1), 0), call(at(2), 1)]);
  assert.equal(answerStart(answer, spoken, 16), 7.92);
  const byLength = answerStart(answer, [], 16)!;
  assert.ok(byLength > 7 && byLength < 9.5, String(byLength));
  assert.equal(answerStart(answerOf(content, []), spoken, 16), null, "nothing before it");
});

test("a saved recording is silent until it is at the answer", async () => {
  resetResponseAudioForTests();
  let answer!: (r: unknown) => void;
  globalThis.fetch = (() => new Promise((done) => { answer = done; })) as unknown as typeof fetch;
  const settle = () => new Promise((done) => setTimeout(done));
  await playResponseAudio("m1", "nova", (_, duration) => duration! / 2);
  const el = FakeAudio.last;
  assert.equal(el.paused, false, "started by the tap");
  assert.equal(el.muted, true);
  assert.equal(replyAudio("m1"), null);
  answer({ ok: false });
  await settle();
  assert.equal(el.muted, true, "its length isn't known yet");
  el.duration = 20;
  el.dispatchEvent(new Event("loadedmetadata"));
  await settle();
  assert.equal(el.muted, false);
  assert.equal(el.currentTime, 10);
  assert.equal(replyAudio("m1")!.began, 10);

  await playResponseAudio("m2", "nova", () => 5);
  assert.equal(el.muted, true);
  await playResponseAudio("m3", "nova");
  assert.equal(el.muted, false, "another reply took over while it was loading");
  answer({ ok: false });
  await settle();
  assert.equal(el.currentTime, 10);
});

test("the clip kept in this tab: a whole reply starts at the answer, a read of the answer at its start", async () => {
  const say = () => captureLiveFrame(new Float32Array(8000), 1000);
  resetResponseAudioForTests();
  setLiveSpeech(true, "t1");
  applyResponseAudioEvent({ _type: "response_audio", turn_id: "t1", assistant_message_id: "m1", status: "recording", available: false });
  say();
  setLiveSpeech(false);
  await playResponseAudio("m1", "nova", () => 3);
  assert.equal(replyAudio("m1")!.position, 3);

  resetResponseAudioForTests();
  Object.assign(startBubbleSpeech("m1", { bubble: 2, word: 0 }), { done: true, whole: true });
  say();
  endBubbleSpeech("m1");
  await playResponseAudio("m1", "nova", () => 3);
  assert.equal(replyAudio("m1")!.position, 0);
  assert.deepEqual(replyAudio("m1")!.from, { bubble: 2, word: 0 });

  resetResponseAudioForTests();
  Object.assign(startBubbleSpeech("m1", { bubble: 1, word: 0, picked: true }), { done: true, whole: true });
  say();
  endBubbleSpeech("m1");
  assert.equal(useResponseAudio.getState().keptId, null, "a read picked in the text isn't the speaker's");
});

test("a read is found again in the reply's text, also after the reply grew", () => {
  const root = win.document.createElement("div");
  const bubble = (html: string) => `<div data-assistant-bubble><div class="markdown-body">${html}</div></div>`;
  root.innerHTML = bubble("<p>Checking it.</p>") + bubble("<p>Disk full. Freed <b>it</b>.</p><pre>df</pre><p>Done.</p>");
  const read = () => readWords(root as unknown as Element);
  const from = placeOf(read(), 4);
  assert.deepEqual(from, { bubble: 1, word: 2 });
  assert.equal(textFrom(read(), 4), "Freed it.\n\nDone.");
  root.innerHTML += bubble("<p>More.</p>");
  assert.equal(wordAt(read(), from), 4);
  assert.equal(wordAt(read(), undefined), 0);
});
