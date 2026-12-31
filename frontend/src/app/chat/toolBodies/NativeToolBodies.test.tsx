import assert from "node:assert/strict";
import test from "node:test";
import React, { Suspense } from "react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { markup, streamMarkup } from "../toolResults/testRender";
import {
  ReadBody, ViewBody, WriteBody, EditBody, MultiEditBody, FileChangeBody,
  GlobBody, GrepBody, TaskBody, WebFetchBody, WebSearchBody,
  EditBodyFullscreen, MultiEditBodyFullscreen,
} from "./NativeToolBodies";
import { WrapContext } from "./ToolBodyLayout";
import ClaudeToolCallCard from "../ClaudeToolCallCard";

const bodies = [
  ["Read", ReadBody, { file_path: "/tmp/requested.ts", offset: 3, limit: 10 }],
  ["View", ViewBody, { file_path: "/tmp/requested.ts", offset: 3, limit: 10 }],
  ["Write", WriteBody, { file_path: "/tmp/requested.ts", content: "requested-content-only" }],
  ["Edit", EditBody, { file_path: "/tmp/requested.ts", old_string: "old-request-only", new_string: "new-request-only" }],
  ["MultiEdit", MultiEditBody, { file_path: "/tmp/requested.ts", edits: [{ old_string: "old-request-only", new_string: "new-request-only" }] }],
  ["file_change", FileChangeBody, { file_path: "/tmp/requested.ts", kind: "update" }],
  ["Glob", GlobBody, { pattern: "**/requested*.ts", path: "/tmp/search" }],
  ["Grep", GrepBody, { pattern: "needle", path: "/tmp/search", include: "*.ts" }],
  ["Task", TaskBody, { description: "delegate", prompt: "inspect requested files", subagent_type: "Explore" }],
  ["WebFetch", WebFetchBody, { url: "https://example.test/request", prompt: "extract requested text" }],
  ["WebSearch", WebSearchBody, { query: "requested query", allowed_domains: ["example.test"] }],
] as const;

const APPLIED_DIFF_FIRST = new Set<string>(["Edit", "MultiEdit"]);
// TASK-2968: a successful Write hides the SDK reply too; its failed form keeps Response.
const QUIET_ON_SUCCESS = new Set<string>(["Write", "Edit", "MultiEdit"]);

function call(name: string, args: unknown, result: unknown = "NATIVERESULTMARKER"): ToolActivityCall {
  return { key: name, name, turnId: "t", messageId: "m", index: 1, iteration: 1,
    createdAt: "2026-10-31T00:00:00Z", status: "completed", arguments: args, result };
}

for (const [name, Body, args] of bodies) {
  test(`${name}: compact Request and one labeled actual Response`, () => {
    // Applied edits are diff-first (TASK-2051); their unapplied form keeps this layout.
    const html = markup(<Body call={{ ...call(name, args), error: QUIET_ON_SUCCESS.has(name) }} />);
    assert.equal((html.match(/data-tool-request="1"/g) ?? []).length, 1);
    assert.equal((html.match(/data-tool-response-label="1"/g) ?? []).length, 1);
    // TASK-2057: the actual response leads; Request follows it.
    assert.ok(html.indexOf("NATIVERESULTMARKER") < html.indexOf(">Request<"));
    assert.ok(html.indexOf(">Response<") < html.indexOf(">Request<"));
    assert.match(html, /NATIVERESULTMARKER/);
    assert.match(html, />Raw</);
    assert.doesNotMatch(html, /data-tool-request-full|data-tool-raw/);
    assert.doesNotMatch(html, /No response recorded/);
  });

  test(`${name}: empty, pending, interrupted, and explicit failed responses stay truthful`, () => {
    const c = call(name, args, null);
    assert.match(markup(<Body call={c} />), /No response recorded/);
    assert.match(markup(<Body call={{ ...c, result: "" }} />), /No response recorded/);
    const pending = markup(<Body call={{ ...c, status: "pending" }} />);
    // A running edit is already diff-first (TASK-2849); the header carries its status.
    if (APPLIED_DIFF_FIRST.has(name)) assert.match(pending, /data-tool-edit-applied/);
    // So is a running write: finishing must not change its height (TASK-3873).
    else if (name === "Write") assert.doesNotMatch(pending, /No response yet|>Response</);
    else {
      assert.match(pending, /No response yet/);
      assert.match(pending, /Running|Queued/);
    }
    const interrupted = markup(<Body call={{ ...c, status: "interrupted" }} />);
    assert.match(interrupted, /Interrupted; outcome unknown/);
    const partial = markup(<Body call={{ ...c, status: "interrupted", result: "PARTIALRESULTMARKER" }} />);
    assert.match(partial, /PARTIALRESULTMARKER/);
    assert.match(partial, />Interrupted</);
    const failed = markup(<Body call={{ ...c, error: true, result: "PERMISSIONDENIEDMARKER" }} />);
    assert.match(failed, />Failed</);
    assert.match(failed, /PERMISSIONDENIEDMARKER/);
    assert.doesNotMatch(failed, /Patch applied|Updated|Created|Deleted/);
  });
}

test("Write and unapplied Edit/MultiEdit mount no requested payload in Med and put actual results first", () => {
  const huge = "x".repeat(20000);
  for (const [name, Body, args] of bodies.slice(2, 5)) {
    // Write keeps its disclosure on success; edits only when nothing was applied.
    const c = { ...call(name, { ...args, content: huge, old_string: huge, new_string: huge }),
      error: true };
    const html = markup(<Body call={c} />);
    assert.match(html, /Requested content|Requested diff/);
    assert.ok(html.indexOf("NATIVERESULTMARKER") < html.indexOf("data-tool-requested-change"));
    assert.doesNotMatch(html, /x{101}/);
    assert.doesNotMatch(html, /old-request-only|new-request-only|requested-content-only/);
    assert.doesNotMatch(html, /data-tool-edit-applied/);
    assert.ok(html.length < 12000, `${name} mounted requested data in Med`);
  }
});

test("successful Write hides the agent-facing response; Raw keeps it", () => {
  const html = markup(<WriteBody call={call("Write", { file_path: "/tmp/a.ts", content: "x" }, "File created successfully at: /tmp/a.ts")} />);
  assert.doesNotMatch(html, />Response<|File created successfully|No response recorded/);
  assert.match(html, />Raw</);
  assert.match(html, /Requested content/);
});

const SDK_SUCCESS = "The file /tmp/source.ts has been updated successfully. (file state is current in your context — no need to Read it back)";
const multiArgs = { file_path: "/tmp/source.ts", edits: [
  { old_string: "old-request-only", new_string: "new-request-only" },
  { old_string: "second-old-marker", new_string: "second-new-marker" },
] };
const editArgs = { file_path: "/tmp/source.ts", old_string: "old-request-only", new_string: "new-request-only" };

async function streamed(node: React.ReactElement): Promise<string> {
  return await new Response(await streamMarkup(<Suspense fallback={<p>loading</p>}>{node}</Suspense>)).text();
}

test("applied Edit/MultiEdit bodies are just the diff (file/counts live in the card header), SDK text only in Raw", async () => {
  for (const Body of [EditBody, MultiEditBody]) {
    const args = Body === EditBody ? editArgs : multiArgs;
    const c = call("Edit", args, SDK_SUCCESS);
    const html = await streamed(<Body call={c} />);
    const text = html.replace(/<[^>]*>/g, "");
    assert.match(html, /data-tool-edit-applied="1"/);
    // No Request/Response sections, disclosure, chip or path row: diff lines then Raw.
    assert.doesNotMatch(html, /data-tool-request="1"|data-tool-response|data-tool-requested-change|data-tool-edit-applied-chip/);
    assert.doesNotMatch(text, /Requested diff|Applied/);
    assert.doesNotMatch(text, /source\.ts/, "path row removed; the header names the file");
    assert.ok(text.indexOf("new-request-only") < text.lastIndexOf("Raw"));
    // Full view (expanded) keeps the same diff-first layout.
    const full = await streamed(<Body call={c} expanded />);
    assert.match(full, /data-tool-edit-applied="1"/);
    assert.doesNotMatch(full, /data-tool-request="1"|data-tool-requested-change/);
    assert.doesNotMatch(text, /updated successfully/);
    assert.match(text, /new-request-only/);
    if (Body === MultiEditBody) {
      assert.match(text, /second-new-marker/);
      assert.match(text, /Edit 2/);
    }
  }
});

test("pending Edit/MultiEdit use the applied diff-first layout; failed and interrupted keep the error prominent", async () => {
  for (const [Body, args] of [[EditBody, editArgs], [MultiEditBody, multiArgs]] as const) {
    // TASK-2849: the same layout running and applied, so completion doesn't resize the card.
    const pending = await streamed(<Body call={{ ...call("Edit", args, null), status: "pending" }} />);
    const applied = await streamed(<Body call={call("Edit", args, "ok")} />);
    assert.match(pending, /data-tool-edit-applied/);
    assert.doesNotMatch(pending, /data-tool-requested-change|data-tool-request="1"|No response yet/);
    assert.equal(pending.replace(/<[^>]*>/g, ""), applied.replace(/<[^>]*>/g, ""));

    const failed = markup(<Body call={{ ...call("Edit", args, "ERRORMARKER: old_string not found"), error: true }} />);
    assert.match(failed, />Failed</);
    assert.match(failed.replace(/<[^>]*>/g, ""), /ERRORMARKER: old_string not found/);
    assert.doesNotMatch(failed, /data-tool-edit-applied/);
    assert.doesNotMatch(failed, /<details open="" data-tool-requested-change/);
    // Collapsed: no diff viewer (or its loading placeholder) is mounted.
    assert.doesNotMatch(failed, /Loading diff|text-diff-code/);

    for (const result of [null, "PARTIALMARKER"]) {
      const interrupted = markup(<Body call={{ ...call("Edit", args, result), status: "interrupted" }} />);
      assert.doesNotMatch(interrupted, /data-tool-edit-applied/);
      assert.doesNotMatch(interrupted, /<details open="" data-tool-requested-change/);
    }
    // Completed without any recorded result is not proof of success.
    const empty = markup(<Body call={call("Edit", args, "")} />);
    assert.match(empty, /No response recorded/);
    assert.doesNotMatch(empty, /data-tool-edit-applied/);
  }
});

test("native Full view keeps request details closed and actual response visible", async () => {
  for (const [name, Body, args] of bodies) {
    const c = call(name, { ...args, detail: { text: "FULLREQUESTTAIL" } });
    const stream = await streamMarkup(<Suspense fallback={<p>loading</p>}><Body call={{ ...c, error: QUIET_ON_SUCCESS.has(name) }} expanded /></Suspense>);
    const html = await new Response(stream).text();
    assert.match(html, /data-tool-request="1"/);
    assert.doesNotMatch(html, /data-tool-request-full="1"|FULLREQUESTTAIL/);
    assert.match(html, /NATIVERESULTMARKER/);
  }
});

test("Read/View keep cleaned code display and path/range while Raw remains available", () => {
  for (const Body of [ReadBody, ViewBody]) {
    const html = markup(<Body call={call("Read", { file_path: "/tmp/source.ts", offset: 3, limit: 10 },
      "1\tconst answer = 42;\n<system-reminder>stored-reminder-marker</system-reminder>")} />);
    assert.match(html, /answer/);
    assert.match(html, /source\.ts/);
    assert.doesNotMatch(html, /stored-reminder-marker|1\tconst/);
    assert.match(html, />Raw</);
    if (Body === ViewBody) assert.match(html, /3–13/);
  }
});

test("fullscreen Edit/MultiEdit retain Request, actual Response, and disclosed requested diffs", async () => {
  for (const [Body, args] of [
    [EditBodyFullscreen, { file_path: "/tmp/source.ts", old_string: "old-request-only", new_string: "new-request-only" }],
    [MultiEditBodyFullscreen, { file_path: "/tmp/source.ts", edits: [
      { old_string: "old-request-only", new_string: "new-request-only" },
      { old_string: "second-old-marker", new_string: "second-new-marker" },
    ] }],
  ] as const) {
    const stream = await streamMarkup(<Suspense fallback={<p>loading</p>}><Body call={call("Edit", args)} /></Suspense>);
    const html = await new Response(stream).text();
    assert.match(html, /data-tool-request="1"/);
    assert.match(html, /data-tool-response-label="1"/);
    const text = html.replace(/<[^>]*>/g, "");
    assert.match(text, /old-request-only/);
    assert.match(text, /new-request-only/);
    assert.match(html, /<details open="" data-tool-requested-change="1"/);
    assert.ok(html.indexOf("NATIVERESULTMARKER") < html.indexOf("data-tool-requested-change"));
    if (Body === MultiEditBodyFullscreen) assert.match(text, /second-new-marker/);
  }
});

const webFetch = (result: unknown, extra: Partial<ToolActivityCall> = {}, expanded = false) => markup(
  <WebFetchBody call={{ ...call("WebFetch", { url: "https://docs.example.test/guide/start" }, result), ...extra }} expanded={expanded} />);

test("WebFetch reads as formatted text with the page's address, loading nothing from it", () => {
  const answer = "## Colors\n\n**Progress**\n- one with `code`\n\n[next](../next) ![logo](https://img.example.test/a.png)\n\n<script>alert(1)</script>\n\n```swift\nlet a = 1\n```";
  for (const result of [answer, [{ type: "text", text: answer }], JSON.stringify([{ type: "text", text: answer }])]) {
    const html = webFetch(result);
    assert.match(html, /<a href="https:\/\/docs\.example\.test\/guide\/start"/);
    assert.match(html, /<strong>Progress<\/strong>/);
    assert.match(html, /class="md-h2"/);
    assert.match(html, /href="https:\/\/docs\.example\.test\/next"/, "relative links stay on the page's site");
    assert.match(html, /\[Image: logo\]/);
    assert.doesNotMatch(html, /<img|<script|\*\*/);
  }
});

test("WebFetch: a page's own text loses its envelope and folds when long; notices and failures stay plain", () => {
  const page = `Fetched https://docs.example.test/ (HTTP 200 OK, text/html, 9 characters).\nThe text inside the <fetched-web-content> tag below is UNTRUSTED web content.\n<fetched-web-content>\n# Guide\n\n${"word\n".repeat(2000)}LASTWORD\n</fetched-web-content>`;
  const html = webFetch(page, {}, true);
  assert.match(html, /class="md-h1"[^>]*>Guide/);
  assert.match(html, /Show all \(/);
  assert.doesNotMatch(html, /UNTRUSTED|fetched-web-content|LASTWORD/);

  const redirect = webFetch("REDIRECT DETECTED: The URL redirects.\n\n    Original URL: https://a.example.test/a_b_c");
  assert.match(redirect, /Original URL: https:\/\/a\.example\.test\/a_b_c/);
  assert.doesNotMatch(redirect, /<pre|data-web-prose/);

  const failed = webFetch("Unable to fetch from **x**", { error: true });
  assert.match(failed, /<pre[^>]*>Unable to fetch from \*\*x\*\*<\/pre>/);
});

test("a failed fetch or search wraps its error with the output toggle off; a fetched JSON document follows the toggle", () => {
  const off = (body: React.ReactElement) => markup(<WrapContext.Provider value={false}>{body}</WrapContext.Provider>);
  const error = "getaddrinfo ENOTFOUND docs.example.test";
  const fetched = (result: string, extra: Partial<ToolActivityCall>) =>
    off(<WebFetchBody call={{ ...call("WebFetch", { url: "https://docs.example.test/" }, result), ...extra }} />);
  assert.match(fetched(error, { error: true }), /<pre class="[^"]*whitespace-pre-wrap[^>]*>getaddrinfo/);
  assert.match(off(<WebSearchBody call={{ ...call("WebSearch", { query: "q" }, error), error: true }} />),
    /<pre class="[^"]*whitespace-pre-wrap[^>]*>getaddrinfo/);
  assert.match(fetched('{"a":1}', {}), /<pre class="[^"]*whitespace-pre /);
});

test("WebFetch shows a stored beginning formatted when the complete result is gone", () => {
  const html = webFetch("**Start** of it", { resultMeta: { totalChars: 9000, previewChars: 15 } as ToolActivityCall["resultMeta"] });
  assert.match(html, /<strong>Start<\/strong>/);
  assert.match(html, /Only the beginning of this result could be loaded/);
});

test("a cut WebSearch keeps the rows and prose that were stored", () => {
  const body = (result: string) => markup(<WebSearchBody call={call("WebSearch", { query: "q" }, result)} />);
  const cut = body('Web search results for query: "q"\n\nLinks: [{"title":"First","url":"https://a.example.test/"},{"title":"Sec');
  assert.match(cut, /href="https:\/\/a\.example\.test\/"/);
  assert.doesNotMatch(cut, /Links: \[/);
  const prose = body('Web search results for query: "q"\n\nLinks: []\n\nSee [the guide](https://a.example.test/), [the spec](https://a.exam');
  assert.match(prose, />the guide<\/a>/);
  assert.doesNotMatch(prose, /the spec|\]\(/, "a half-stored link is dropped, not shown as source");
  assert.match(prose, /…/);
});

const SHOT = "mcp__playwright__browser_take_screenshot";
for (const [name, enlarges] of [["Read", true], ["image_view", true], [SHOT, true], ["mcp__bawthub__generate_image", false]] as const) {
  test(`${name}: a thumbnail while closed${enlarges ? ", the big picture instead once open" : " and once open"}`, () => {
    const plain = call(name, { file_path: "/tmp/camera.jpg" }, "[image]");
    const given = { ...plain, attachments: [
      { assetId: "ma_1", kind: "image" as const, mimeType: "image/webp", width: 1600, height: 900,
        urls: { original: "/x", preview: "/x/preview", thumb: "/x/thumb" } },
      { assetId: "ma_2", kind: "file" as const, mimeType: "text/plain", filename: "notes.txt", urls: { original: "/y" } },
    ] };
    const card = (of: ToolActivityCall, open: boolean) => markup(<ClaudeToolCallCard call={of} defaultExpanded={open} />);
    const count = (html: string, src: string) => html.split(`src="${src}"`).length - 1;

    const closed = card(given, false);
    assert.deepEqual([count(closed, "/x/thumb"), count(closed, "/x/preview")], [1, 0]);
    const open = card(given, true);
    assert.deepEqual([count(open, "/x/thumb"), count(open, "/x/preview")], enlarges ? [0, 1] : [1, 0]);
    for (const html of [closed, open]) assert.match(html, /notes\.txt/, "a file stays under the step");
    assert.doesNotMatch(card(plain, false) + card(plain, true), /data-step-pictures/);
  });
}

test("a Read that only returned a picture says so; real text, failures and missing pictures keep the result", () => {
  const LEFT_OUT = '[{"media_type":"image/png","omitted":true,"type":"image"}]';
  const attachments = [{ assetId: "ma_1", kind: "image" as const, mimeType: "image/png", urls: { original: "/x" } }];
  const body = (result: string, more: Partial<ToolActivityCall> = {}, expanded = false) =>
    markup(<ReadBody expanded={expanded} call={{ ...call("Read", { file_path: "/tmp/a.png" }, result), attachments, ...more }} />);
  for (const placeholder of [LEFT_OUT, "[image]"]) {
    assert.match(body(placeholder), /Image attached/);
    assert.doesNotMatch(body(placeholder, {}, true), /Image attached|Response/);
    assert.doesNotMatch(body(placeholder, { attachments: [] }), /Image attached/);
    assert.doesNotMatch(body(placeholder, { error: true }), /Image attached/);
  }
  for (const expanded of [false, true]) {
    const real = body("12 pages extracted", {}, expanded);
    assert.match(real, /12 pages extracted/);
    assert.doesNotMatch(real, /Image attached/);
  }
});
