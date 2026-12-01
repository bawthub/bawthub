import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import GenericToolResultBody from "../GenericToolResultBody";
import { MAX_HIGHLIGHT_CHARS } from "../HighlightedCode";
import { rawLanguage, rawText } from "./ToolResultParts";

const textOf = (html: string) => html.replace(/<[^>]+>/g, "")
  .replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// TASK-2085: Raw colors JSON, leaves anything else plain, never changes the text.
test("Raw text is JSON-highlighted only when it parses as JSON", () => {
  assert.equal(rawLanguage(rawText({ task_id: "TASK-1", n: 2 })), "json", "a Request is always JSON");
  assert.equal(rawLanguage('[{"type":"text","text":"ok"}]'), "json");
  assert.equal(rawLanguage("plain stdout\nline 2"), undefined);
  assert.equal(rawLanguage(""), undefined);
  assert.equal(rawLanguage(`"${"x".repeat(MAX_HIGHLIGHT_CHARS)}"`), undefined, "size guard skips parse and color");
});

test("highlighted Raw keeps the exact stored text", () => {
  const stored = '{"a": 1,\n   "b":[true, null, "q\\"x"]}';
  const render = (language?: string) => renderToStaticMarkup(
    <GenericToolResultBody value={stored} text={stored} structured={false} expanded={false} wide={false} language={language} />,
  );
  const colored = render(rawLanguage(stored));
  assert.match(colored, /class="hljs-(attr|punctuation|literal|number)"/);
  assert.equal(textOf(colored), stored);
  const plain = render(undefined);
  assert.doesNotMatch(plain, /hljs-/);
  assert.equal(textOf(plain), stored);
});

test("highlighted Raw keeps CRLF after real HTML parsing", () => {
  const stored = '{\r\n  "a": 1,\r\n  "b": "x"\r\n}';
  const markup = renderToStaticMarkup(
    <GenericToolResultBody value={stored} text={stored} structured={false} expanded={false} wide={false} language={rawLanguage(stored)} />,
  );
  assert.match(markup, /hljs-/);
  // Browsers' HTML tokenizer rewrites a literal CR to LF (happy-dom doesn't), so
  // the markup must carry CR only as a character reference.
  assert.doesNotMatch(markup, /\r/, "no literal CR for the parser to normalize");
  const win = new Window();
  try {
    const host = win.document.createElement("div");
    host.innerHTML = markup;
    assert.equal(host.querySelector("pre")?.textContent, stored);
  } finally {
    win.close();
  }
});
