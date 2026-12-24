import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AvatarSubtitles, { subtitleWindowStart, subtitleWords } from "./AvatarSubtitles";

test("only show sent feedback while waiting outside chat, never through playback", () => {
  function render(conversationVisible: boolean, content = "", status = "streaming") {
    const stream = { userMessageId: "1", userMessage: { content: "Question" }, content, status } as ComponentProps<typeof AvatarSubtitles>["stream"];
    return renderToStaticMarkup(createElement(AvatarSubtitles, {
      stream, conversationVisible, speaking: true, voiceOn: false, botName: "Ada",
      inCall: false, onOpenConversation() {}, onStopVoice() {},
    }));
  }
  assert.match(render(false), /Question.*Sent.*thinking/);
  assert.equal(render(true), "");
  for (const visible of [false, true]) {
    const reply = render(visible, "Answer");
    assert.match(reply, /Answer/);
    assert.doesNotMatch(reply, /Question|Sent|thinking/);
  }
  for (const status of ["idle", "error", "admitting"]) assert.doesNotMatch(render(false, "", status), /Question|Sent|thinking/);
});

test("subtitle words drop markdown the voice doesn't read", () => {
  assert.deepEqual(
    subtitleWords("## Plan\n- **Dentist** at [nine](https://example.com), `then` lunch\n```\ncode\n```\ndone"),
    ["Plan", "Dentist", "at", "nine,", "then", "lunch", "done"],
  );
});

test("long replies page in fixed windows around the next word", () => {
  assert.equal(subtitleWindowStart(0, 50), 0);
  assert.equal(subtitleWindowStart(21, 50), 0);
  assert.equal(subtitleWindowStart(22, 50), 22);
  // Fully spoken: stay on the last window instead of an empty one.
  assert.equal(subtitleWindowStart(44, 44), 22);
});

test("TASK-3223: the lit word follows word timings against audio played", async () => {
  const { spokenText } = await import("../chat/spokenWords");
  const words = [{ text: "Hello ", at: 0 }, { text: "there ", at: 0.5 }, { text: "friend ", at: 1.1 }];
  // 1.2 s received, 0.6 s still buffered: 0.6 s played.
  assert.equal(spokenText(words, 1.2, 0.6), "Hello there");
  assert.equal(spokenText(words, 1.2, 1.2), "Hello");
  assert.equal(spokenText(words, 2, 0), "Hello there friend");
});

test("TASK-3870: in a call every word that has arrived was heard, so it is lit", () => {
  const html = renderToStaticMarkup(createElement(AvatarSubtitles, {
    stream: null, speaking: true, voiceOn: true, botName: "Ada", inCall: true,
    callReply: "Sure, the weather", onOpenConversation() {}, onStopVoice() {},
  }));
  assert.match(html, /<span class="text-white">Sure, the weather<\/span>/);
});
