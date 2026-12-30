import assert from "node:assert/strict";
import test, { after } from "node:test";
import { Window } from "happy-dom";
import { readSentences, readWords, wordRange } from "./replyText";
import { quietWatch, sentenceAt, sentenceTimes, spokenStarts, stepSentence } from "./sentenceTimes";

const win = new Window();
Object.assign(globalThis, { document: win.document, NodeFilter: win.NodeFilter, Element: win.Element, Text: win.Text });
after(() => win.happyDOM.abort());

function reply(html: string) {
  const root = document.createElement("div");
  root.innerHTML = `<div data-assistant-bubble><div class="markdown-body">${html}</div></div>`;
  const words = readWords(root);
  const sentences = readSentences(words);
  return { words, sentences, texts: words.map((w) => w.text), read: sentences.map((s) => wordRange(words[s.from]!, words[s.to - 1]!).toString()) };
}
/** One word each half second. */
const say = (text: string, from = 0) => text.split(" ").map((t, i) => ({ text: t, at: from + i / 2 }));

test("the marks go once the voice has run out for a while, not in a short gap or a pause", () => {
  const quiet = quietWatch();
  const out = { position: 2, arrived: 2 };
  assert.equal(quiet({ position: 1.5, arrived: 2 }, 1.4, true, 0), false);
  assert.equal(quiet(out, 1.4, true, 500), false);
  assert.equal(quiet(out, 1.4, true, 1000), false);
  // More arrives in time: running speech never flickers.
  assert.equal(quiet({ position: 2, arrived: 2.4 }, 1.4, true, 1100), false);
  const end = { position: 2.4, arrived: 2.4 };
  assert.equal(quiet(end, 2.1, true, 1500), false);
  // Paused right there, for however long: the place stays.
  assert.equal(quiet(end, 2.1, false, 1600), false);
  assert.equal(quiet(end, 2.1, false, 60_000), false);
  assert.equal(quiet(end, 2.1, true, 60_100), false);
  // The bot went off to work.
  assert.equal(quiet(end, 2.1, true, 61_000), true);
  assert.equal(quiet(end, 2.1, false, 61_100), true);
  // It speaks again: the old word stays dark until a new one begins.
  assert.equal(quiet({ position: 2.4, arrived: 5 }, 2.1, true, 70_000), true);
  assert.equal(quiet({ position: 3, arrived: 5 }, 2.1, true, 70_600), true);
  assert.equal(quiet({ position: 3.1, arrived: 5 }, 3.1, true, 70_700), false);
});

test("a reply that speaks again after its bot worked keeps its last word dark", () => {
  // Its marks were taken down in the pause and are drawn afresh now.
  const quiet = quietWatch();
  assert.equal(quiet({ position: 2.72, arrived: 2.72 }, 1.8, true, 0), true);
  assert.equal(quiet({ position: 2.73, arrived: 2.96 }, 1.8, true, 100), true);
  assert.equal(quiet({ position: 2.9, arrived: 3.5 }, 2.88, true, 300), false);
  // The first sound of a reply is marked at once.
  assert.equal(quietWatch()({ position: 0.1, arrived: 0.1 }, 0, true, 0), false);
  assert.equal(quietWatch()({ position: 1, arrived: 3 }, 0.8, true, 0), false);
});

test("tapping an earlier sentence after the voice went quiet marks it at once", () => {
  const quiet = quietWatch();
  const out = { position: 2, arrived: 2 };
  quiet(out, 1.4, true, 0);
  assert.equal(quiet(out, 1.4, true, 900), true);
  assert.equal(quiet({ position: 0.5, arrived: 2 }, 0.5, true, 1000), false);
});

test("sentences follow the rendered text: across inline marks, never across blocks, no code", () => {
  const r = reply(`<p>It is <strong>very</strong>, <em>ver</em>y warm. Go <a href="#">out</a>!</p><pre>const x = 1;</pre>
    <ul><li>First point</li><li>Second one. And <code>more</code>.</li></ul><p>One
wrapped line.<br>Another</p>`);
  assert.deepEqual(r.read, ["It is very, very warm.", "Go out!", "First point", "Second one.", "And more.", "One\nwrapped line.", "Another"]);
  assert.ok(!r.texts.includes("const"));
  assert.ok(r.texts.includes("very"), "a word split by a tag is one word");
});

test("each sentence starts when its first word is said; parts not spoken have no start", () => {
  const { texts, sentences } = reply("<p>One two three. Skipped here entirely today. Four five six.</p><p>Not said yet.</p>");
  const { starts } = sentenceTimes(texts, sentences, [...say("One two three."), ...say("Four five six.", 1.5)], null);
  assert.deepEqual(starts, [0, null, 1.5, null]);
});

test("a sentence whose first words are said differently still starts before its first match", () => {
  const { texts, sentences } = reply("<p>All good here. 7:42 PM was the time.</p>");
  const { starts } = sentenceTimes(texts, sentences, [...say("All good here."), ...say("seven forty-two was the time.", 1.5)], null);
  assert.ok(starts[1]! >= 1 && starts[1]! < 2.5, String(starts[1]));
});

test("a common pair of words further on doesn't pull the reading past a part", () => {
  const { texts, sentences } = reply("<p>Start with it now. Cost is about $5 or $6 of the total. Then one more plain sentence here. The end of the story is far away.</p>");
  const { starts } = sentenceTimes(texts, sentences,
    say("Start with it now. Cost is about five dollars or six dollars of the total. Then one more plain sentence here."), null);
  assert.ok(starts[2] !== null);
  assert.equal(starts[3], null, "its words aren't said yet");
});

test("estimated times find the sentence but light no word", () => {
  const { texts, sentences } = reply("<p>One two. Three four.</p>");
  const { starts, words } = sentenceTimes(texts, sentences, say("One two. Three four.").map((w) => ({ ...w, estimated: true })), null);
  assert.deepEqual(starts, [0, 1]);
  assert.deepEqual(words, []);
});

test("without word times sentences share the length by their size", () => {
  const { texts, sentences } = reply("<p>Aaaa bbbb. Cccc dddd.</p>");
  assert.deepEqual(sentenceTimes(texts, sentences, [], 10).starts, [0, 5]);
});

test("the sentence now, and the one before or after", () => {
  const starts = [0, 4, null, 8];
  assert.equal(sentenceAt(starts, 3.95), 1, "a seek lands just before the start");
  assert.equal(sentenceAt(starts, 7), 1);
  assert.equal(stepSentence(starts, 5, 1), 8);
  assert.equal(stepSentence(starts, 9, 1), null);
  assert.equal(stepSentence(starts, 5, -1), 0);
  assert.equal(stepSentence(starts, 7, -1), 4, "well into a sentence, first back to its start");
  assert.equal(stepSentence(starts, 0.5, -1), 0);
  assert.deepEqual(spokenStarts(say("One two. Three four.")), [0, 1]);
});
