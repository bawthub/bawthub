import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import InlineEdit from "./InlineEdit";
import { RichMarkdown } from "@/lib/MarkdownRenderer";

const props = { placeholder: "Add text", onSave: () => assert.fail("Display must not save") };

test("multiline display preserves stored line and paragraph breaks before editing", () => {
  const value = "PR: example\nCommit: abc\n\nRemaining gaps:\n1. First\n2. Second";
  const html = renderToStaticMarkup(createElement(InlineEdit, { ...props, value, multiline: true }));
  assert.match(html, /class="break-words whitespace-pre-wrap"/);
  assert.ok(html.includes(value));
  assert.doesNotMatch(html, /<textarea/);
});

test("single-line display retains normal whitespace", () => {
  const html = renderToStaticMarkup(createElement(InlineEdit, { ...props, value: "Task title" }));
  assert.match(html, /class="break-words"/);
  assert.doesNotMatch(html, /whitespace-pre-wrap/);
});

test("custom Markdown display renders paragraphs, numbered items and links without editing", () => {
  const value = "PR: https://example.com/pull/1\nCommit: abc\n\nRemaining gaps:\n1. First\n2. Second\n\n**Not deployed.**";
  const html = renderToStaticMarkup(createElement(InlineEdit, {
    ...props, value, multiline: true,
    renderDisplay: (content) => createElement(RichMarkdown, {
      content, className: "[&_p]:whitespace-pre-wrap [&_li]:whitespace-pre-wrap",
    }),
  }));
  assert.match(html, /<ol class="md-ol">/);
  assert.equal((html.match(/<li /g) ?? []).length, 2);
  assert.match(html, /href="https:\/\/example.com\/pull\/1"/);
  assert.match(html, /<strong>Not deployed\.<\/strong>/);
  assert.match(html, /title="Edit"/);
  assert.doesNotMatch(html, /<textarea/);
});

test("empty multiline display retains the placeholder and edit control", () => {
  const html = renderToStaticMarkup(createElement(InlineEdit, { ...props, value: "", multiline: true }));
  assert.match(html, /Add text/);
  assert.match(html, /title="Edit"/);
});
