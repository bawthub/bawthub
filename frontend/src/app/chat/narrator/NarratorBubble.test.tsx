import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { useVoiceCallControls } from "../../voiceCallControls";
import type { Message } from "../messageTypes";
import { NarratorBubble, spokenNow } from "./NarratorBubble";
import { useLiveNarration } from "./useNarration";

const line = { id: "lv-2", bot: "bot-a", text: "Two are left. The door is", at: 5, answers: ["lv-q"], over: false };
const said = (id: string, content: string): Message => ({ id, role: "assistant", content });
// Server rendering reads a store's initial state, so the tests set that.
const state = (patch: object) => Object.assign(useVoiceCallControls.getInitialState(), patch);
afterEach(() => state({ voiceLine: null, saidLines: [], heardItems: [], botHeard: false, botSpeaking: false }));
const bubble = (...lines: Message[]) => renderToStaticMarkup(<NarratorBubble lines={lines} />);
const words = (html: string) => html.replace(/<[^>]+>/g, "");

test("finished words read as one text under Narrator's name", () => {
  const html = bubble(said("lv-1", "One is fixed."), said("lv-2", "Two are left."));
  assert.equal(words(html), "OpenAI NarratorOne is fixed. Two are left.");
  assert.match(html, /aria-label="OpenAI Narrator"/);
  assert.doesNotMatch(html, /Speaking|narrator-word"|narrator-meter/);
  assert.match(bubble(said("lv-own-1", "All nine pass.")), /aria-label="Narrator".*Narrator<\/div><div [^>]*><div>All nine pass\./);
  assert.equal(bubble(said("lv-1", "")), "");
  assert.match(bubble(said("lv-own-1", "All nine pass."), said("lv-own-2", "Next.")), /<div>All nine pass\. Next\.<\/div>/);
});

test("what the call couldn't open is there as a link (TASK-4746)", () => {
  const html = bubble(said("lv-app-1", "The link is in our chat. [Models](/settings/models)"));
  assert.match(html, /aria-label="Narrator"/);
  assert.match(html, /The link is in our chat\. <a href="\/settings\/models"/);
});

test("while it talks, the sentence and the word being heard are lit", () => {
  state({ voiceLine: line, botHeard: true });
  const html = bubble(said("lv-1", "One is fixed."), said("lv-2", ""));
  assert.equal(words(html), "OpenAI NarratorSpeakingOne is fixed. Two are left. The door is");
  assert.match(html, /narrator-now">The door <span class="narrator-word">is</);
  assert.doesNotMatch(html, /data-sounding/);
  state({ botSpeaking: true });
  assert.match(bubble(said("lv-2", "")), /data-sounding/);
  // Saved before it was heard to the end: only what was heard shows.
  assert.equal(words(bubble(said("lv-2", "Two are left. The door is still open."))), "OpenAI NarratorSpeakingTwo are left. The door is");
  state({ botHeard: false });
  assert.equal(words(bubble(said("lv-2", "Two are left. The door is still open."))), "OpenAI NarratorTwo are left. The door is still open.");
});

test("a decimal doesn't end the sentence", () => {
  assert.deepEqual(spokenNow("Done. It costs 5. 25 now"), { before: "Done.", sentence: "It costs 5. 25 ", word: "now" });
  assert.deepEqual(spokenNow("Hi."), { before: "", sentence: "", word: "Hi." });
});

function Live({ bot, messages }: { bot: string; messages: Message[] }) {
  const { inChat, afterCaller } = useLiveNarration(bot, messages);
  const ids = (lines: Message[]) => lines.map((m) => m.id).join(" ");
  return <>{[ids(inChat) && `${ids(inChat)} in the chat`, ids(afterCaller) && `${ids(afterCaller)} after the caller`].filter(Boolean).join(", ") || "none"}</>;
}
const live = (bot: string, messages: Message[] = []) => renderToStaticMarkup(<Live bot={bot} messages={messages} />);

test("a line shows in its own chat until its saved message is there", () => {
  state({ voiceLine: line });
  assert.equal(live("bot-a"), "lv-2 in the chat");
  assert.equal(live("bot-b"), "none");
  assert.equal(live("bot-a", [said("lv-2", "Two are left.")]), "none");
  state({ heardItems: [{ item: "lv-q", text: "Is it fixed?" }] });
  assert.equal(live("bot-a"), "lv-2 after the caller");
  state({ voiceLine: { ...line, text: "" } });
  assert.equal(live("bot-a"), "none", "nothing heard yet");
});

test("a line said before stays while its saved message is on its way (TASK-4865)", () => {
  state({ voiceLine: line, saidLines: [{ ...line, id: "lv-0", answers: [], over: true }, { ...line, id: "lv-1", over: true }] });
  assert.equal(live("bot-a"), "lv-0 lv-1 lv-2 in the chat");
  assert.equal(live("bot-a", [said("lv-0", "Hi.")]), "lv-1 lv-2 in the chat");
  state({ heardItems: [{ item: "lv-q", text: "Is it fixed?" }] });
  assert.equal(live("bot-a"), "lv-0 in the chat, lv-1 lv-2 after the caller");
});
