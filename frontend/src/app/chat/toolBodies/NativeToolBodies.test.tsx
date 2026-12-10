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
