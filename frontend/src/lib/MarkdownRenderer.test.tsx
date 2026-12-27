import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CoreMarkdown, ReasoningText, RichMarkdown } from "./MarkdownRenderer";
import { markdownUrlTransform } from "./markdownPolicy";

const renderCore = (content: string) =>
  renderToStaticMarkup(<CoreMarkdown content={content} className="markdown-body" />);
const renderRich = (content: string) =>
  renderToStaticMarkup(<RichMarkdown content={content} className="markdown-body" />);

test("core renders the shared CommonMark feature set", () => {
  const html = renderCore("# Heading\n\n**bold** and *italic* with `code`.\n\n- one\n- two\n\n> quote\n\n```ts\nconst n = 1;\n```");

  assert.match(html, /class="md-h1"/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /class="md-inline-code"/);
  assert.match(html, /class="md-ul"/);
  assert.match(html, /class="md-blockquote"/);
  assert.match(html, /class="language-ts"/);
  assert.doesNotMatch(html, /Copy code/);
  assert.doesNotMatch(html, /hljs/);
});

test("rich adds GFM tables and highlighted copyable code", () => {
  const html = renderRich("| Name | Value |\n| --- | --- |\n| alpha | 1 |\n\n```ts\nconst n = 1;\n```");

  assert.match(html, /class="md-table-wrap"/);
  assert.match(html, /class="md-table"/);
  assert.match(html, /class="[^"]*hljs[^"]*"/);
  assert.match(html, /aria-label="Copy code"/);
});

test("numbers show as written: a list keeps its first number and a bare one is not a list", () => {
  for (const render of [renderCore, renderRich]) {
    assert.match(render("3. three\n4. four"), /<ol class="md-ol" start="3">/);
    assert.match(render("1. one\n2. two"), /<ol class="md-ol">/);
    assert.match(render("4."), /<p[^>]*>4\.<\/p>/);
    assert.match(render("It is\n\n4.\n\nEasy."), /<p[^>]*>4\.<\/p>/);
  }
});

test("a code block without a language is one block, not inline code per line", () => {
  for (const render of [renderCore, renderRich]) {
    for (const content of ["```\none\n\ntwo\n```", "    one\n    two", "- item\n\n  ```\n  one\n  ```"]) {
      const html = render(content);
      assert.match(html, /<pre class="md-pre"><code>one/);
      assert.doesNotMatch(html, /md-inline-code/);
    }
    assert.match(render("use `one`"), /<code class="md-inline-code">one<\/code>/);
  }
});

test("a link to an uploaded sound plays in place; other upload links stay links", () => {
  for (const render of [renderCore, renderRich]) {
    for (const base of ["/api/chat/uploads", "/v1/uploads"]) {
      const html = render(`- [Voice A](${base}/ma_1#speech.wav)`);
      assert.match(html, /<span id="([^"]+)"[^>]*>Voice A<\/span><audio[^>]*aria-labelledby="\1"[^>]*src="\/api\/chat\/uploads\/ma_1"/);
      assert.doesNotMatch(html, /<a /);
    }
    for (const href of ["/api/chat/uploads/ma_1", "/api/chat/uploads/ma_1#page=2", "https://example.com/a#speech.wav"]) {
      const html = render(`[file](${href})`);
      assert.match(html, /target="_blank"/);
      assert.doesNotMatch(html, /<audio/);
    }
  }
});

test("rich autolinks email addresses without linking inside words or paths", () => {
  const html = renderRich("user@example.com (other@example.com) ✨third@example.com path/user@example.com");

  assert.match(html, /href="mailto:user@example.com"/);
  assert.match(html, /href="mailto:other@example.com"/);
  assert.match(html, /href="mailto:third@example.com"/);
  assert.equal((html.match(/href="mailto:/g) ?? []).length, 3);
  assert.match(html, /path\/user@example.com/);
});

test("core leaves GFM tables as prose and Mermaid as source", () => {
  const table = renderCore("| Name | Value |\n| --- | --- |\n| alpha | 1 |");
  const mermaid = renderCore("```mermaid\ngraph TD; A-->B;\n```");

  assert.doesNotMatch(table, /<table/);
  assert.match(table, /\| Name \| Value \|/);
  assert.match(mermaid, /language-mermaid/);
  assert.doesNotMatch(mermaid, /Rendering diagram/);
});

test("rich recognizes Mermaid fences", () => {
  const html = renderRich("```mermaid\ngraph TD; A-->B;\n```");

  assert.match(html, /Rendering diagram/);
  assert.doesNotMatch(html, /language-mermaid/);
});

test("bare task references become real links unless a host supplies its own button action", () => {
  const linked = renderToStaticMarkup(
    <CoreMarkdown content="Review TASK-696, not `TASK-123`." onTaskReference={() => undefined} />,
  );
  const content = "Review **TASK-938**, not `TASK-123` or [TASK-456](https://example.com).\n\n```text\nTASK-789\n```";

  assert.match(linked, /<button[^>]*>TASK-696<\/button>/);
  assert.match(linked, /<code class="md-inline-code">TASK-123<\/code>/);
  for (const html of [renderCore(content), renderRich(content)]) {
    assert.match(html, /href="\/tasks\/tasks\/TASK-938"[^>]*target="_blank"/);
    assert.match(html, /<strong><a[^>]*>TASK-938<\/a><\/strong>/);
    assert.doesNotMatch(html, /href="\/tasks\/tasks\/TASK-(?:123|456|789)"/);
    assert.match(html, /href="https:\/\/example.com"/);
    assert.doesNotMatch(html, /task-reference:/);
  }
});

test("task Markdown links retain their real URL and new-tab behavior", () => {
  const content = "[the task](/tasks/tasks/TASK-938) [external](https://example.com/tasks/tasks/TASK-938)";
  for (const html of [renderCore(content), renderRich(content)]) {
    assert.match(html, /href="\/tasks\/tasks\/TASK-938"[^>]*target="_blank"/);
    assert.match(html, /href="https:\/\/example.com\/tasks\/tasks\/TASK-938"/);
  }
});

test("core renders malformed fences as content instead of dropping text", () => {
  const unbalancedInline = renderCore("before `unfinished after");
  const unclosedFence = renderCore("before\n\n```ts\nconst unfinished = true;");

  assert.match(unbalancedInline, /before `unfinished after/);
  assert.match(unclosedFence, /const unfinished = true;/);
});

test("core degrades images and GFM task lists without rich media or controls", () => {
  const image = renderCore("![Architecture](https://example.com/diagram.png)");
  const tasks = renderCore("- [x] shipped\n- [ ] pending");

  assert.match(image, /\[Image: Architecture\]/);
  assert.doesNotMatch(image, /<img/);
  assert.doesNotMatch(tasks, /type="checkbox"/);
  assert.match(tasks, /\[x\] shipped/);
});

const renderReasoning = (content: string) =>
  renderToStaticMarkup(<ReasoningText content={content} className="reasoning-markdown" />);

test("reasoning preserves newlines, indentation and wrapping as plain text", () => {
  const content = "Planning:\n\n    indented prose\n\tTabbed  spaces";
  const html = renderReasoning(content);
  assert.ok(html.includes(content));
  assert.match(html, /whitespace-pre-wrap/);
  assert.match(html, /overflow-wrap:anywhere/);
  assert.doesNotMatch(html, /<pre|<code|<p[ >]/);
  // Ordinary chat Markdown is unchanged.
  assert.match(renderCore("x\n\n    indented"), /<pre/);
});

test("reasoning never interprets emphasis, tasks, links, lists or images", () => {
  const content = "Fix **TASK-1273** with `PartialText`.\n\n- one\n- two\n[link](https://example.com)\n![shot](https://example.com/x.png)";
  const html = renderReasoning(content);
  assert.match(html, /Fix TASK-1273 with PartialText\./);
  // Display-only prose uses adjacent lines; no empty row precedes the list.
  assert.match(html, /Fix TASK-1273 with PartialText\.\n- one\n- two\nlink\nshot/);
  assert.doesNotMatch(html, /\*\*|`PartialText`|<strong|<em[ >]|<a[ >]|<code|<ul|<li|<img|href=|src=/);
  assert.match(renderRich("**TASK-1273**"), /<strong><a /);
});

test("reasoning strips headings/fence wrappers and keeps code and HTML escaped", () => {
  const content = "## Plan\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```ts\nconst n = 1;\n```\n<script>alert(1)</script> & end";
  const html = renderReasoning(content);
  assert.match(html, />Plan\n/);
  assert.match(html, /const n = 1;/);
  assert.doesNotMatch(html, /## Plan|```/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; end/);
  assert.doesNotMatch(html, /<h[1-6]|<table|<script|<strong|<pre|<code|hljs|Copy code/);
});

test("long core content stays intact for host-owned clamping", () => {
  const content = `${"Long preview content. ".repeat(80)}TASK-696`;
  const html = renderToStaticMarkup(
    <CoreMarkdown content={content} className="line-clamp-3" onTaskReference={() => undefined} />,
  );

  assert.match(html, /line-clamp-3/);
  assert.match(html, /Long preview content/);
  assert.match(html, /<button[^>]*>TASK-696<\/button>/);
});

test("URL policy allows expected destinations and rejects active content", () => {
  assert.equal(markdownUrlTransform("https://example.com", "href"), "https://example.com");
  assert.equal(markdownUrlTransform("/media/image.png", "src"), "/media/image.png");
  assert.equal(markdownUrlTransform("data:image/png;base64,AAAA", "src"), "data:image/png;base64,AAAA");
  assert.equal(markdownUrlTransform("data:image/png;base64,AAAA", "href"), "");
  assert.equal(markdownUrlTransform("javascript:alert(1)", "href"), "");
  assert.equal(markdownUrlTransform("data:text/html;base64,AAAA", "src"), "");
});

test("first-party upload images become origin-relative; links and foreign hosts untouched", (t) => {
  // First-party hosts are siblings of the page's own host.
  const g = globalThis as { window?: unknown };
  const previous = g.window;
  g.window = { location: { hostname: "dev.bawthub.com", href: "https://dev.bawthub.com/" } };
  t.after(() => { g.window = previous; });
  const pub = "https://app.bawthub.com/api/chat/uploads/ma_01ABC";
  assert.equal(markdownUrlTransform(pub, "src"), "/api/chat/uploads/ma_01ABC");
  assert.equal(markdownUrlTransform("http://app:8642/v1/uploads/ma_01ABC/preview", "src"), "/api/chat/uploads/ma_01ABC/preview");
  assert.equal(markdownUrlTransform("/v1/uploads/ma_01ABC", "src"), "/api/chat/uploads/ma_01ABC");
  assert.equal(markdownUrlTransform(pub, "href"), pub);
  assert.equal(markdownUrlTransform("https://evil.example/api/chat/uploads/x", "src"), "https://evil.example/api/chat/uploads/x");
  assert.equal(markdownUrlTransform("https://bawthub.com.evil.example/api/chat/uploads/x", "src"), "https://bawthub.com.evil.example/api/chat/uploads/x");

  const html = renderRich(`![shot](${pub})`);
  assert.match(html, /<img src="\/api\/chat\/uploads\/ma_01ABC"/);
});

test("html-card fences stay plain code unless the host opts in (TASK-1546)", () => {
  const md = '```html-card title="Demo"\n<b>hi</b><script>x()</script>\n```';
  const plain = renderRich(md);
  assert.doesNotMatch(plain, /data-html-card/);
  assert.match(plain, /aria-label="Copy code"/);
  assert.doesNotMatch(renderCore(md), /data-html-card|<iframe/);

  const ready = renderToStaticMarkup(<RichMarkdown content={md} htmlCards="inline" />);
  assert.match(ready, /data-html-card="ready"/);
  assert.match(ready, />Demo</);
  assert.match(ready, /Run scripts/);

  // Ordinary html fences never become cards.
  assert.doesNotMatch(renderToStaticMarkup(<RichMarkdown content={"```html\n<b>x</b>\n```"} htmlCards="inline" />), /data-html-card/);
});

test("html-card readiness: streaming close is provisional; completed unclosed is source-only", () => {
  const closedAtEof = "```html-card\n<b>x</b>\n```";
  assert.match(renderToStaticMarkup(<RichMarkdown content={closedAtEof} htmlCards="inline" streaming />), /data-html-card="receiving"/);
  assert.match(renderToStaticMarkup(<RichMarkdown content={`${closedAtEof}\n`} htmlCards="inline" streaming />), /data-html-card="ready"/);
  assert.match(renderToStaticMarkup(<RichMarkdown content={"```html-card\n<b>x</b>"} htmlCards="inline" streaming />), /data-html-card="receiving"/);
  const unclosed = renderToStaticMarkup(<RichMarkdown content={"```html-card\n<b>x</b>"} htmlCards="inline" />);
  assert.doesNotMatch(unclosed, /data-html-card/);
});

test("oversized html-card cannot run", () => {
  const md = "```html-card\n" + "a".repeat(262_145) + "\n```";
  assert.match(renderToStaticMarkup(<RichMarkdown content={md} htmlCards="compact" />), /data-html-card="cannot-run"/);
});
