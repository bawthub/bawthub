import assert from "node:assert/strict";
import test from "node:test";

import type { ToolActivityCall } from "../activity/agentActivity";
import { toolDetail } from "../toolMeta";
import { TOOL_FOOTERS, toolFooterId } from "./registry";
import { findToolResultEntry, holdsOnlyPictures, returnsPictures, type ToolResultSummaryEntry } from "./summaries";

const traits = (name: string): ToolResultSummaryEntry | undefined => findToolResultEntry(name);
const detail = (name: string, args: Record<string, unknown>) =>
  toolDetail({ key: "k", name, arguments: args, status: "completed" } as unknown as ToolActivityCall);

test("a tool's card behaviour comes from its registry entry, for both MCP name forms", () => {
  for (const name of ["tasks_update", "mcp__bawthub__steps_set", "projects_list", "tasks_reviews_add", "working_memory_update"]) {
    assert.equal(traits(name)?.resultHeader, true, name);
  }
  assert.equal(traits("mcp__bawthub__tasks_get")?.resultHeader, undefined);
  assert.equal(traits("mcp__bawthub__secret_show")?.opensItself, true);
  assert.equal(traits("bots_send_message")?.bodyAlwaysShown, true);
  assert.equal(traits("SendMessage")?.bodyAlwaysShown, undefined);
});

test("a picture tool's card holds only pictures until its result says otherwise", () => {
  const only = (call: Partial<ToolActivityCall>, name = "mcp__bawthub__attachment_get") =>
    holdsOnlyPictures({ key: "k", name, arguments: { ref: "ma_a" }, status: "completed", ...call } as unknown as ToolActivityCall);
  const result = (items: unknown[], extra = {}) => JSON.stringify({ ref: "ma_a", images: items.length, items, ...extra });
  const image = { ref: "ma_a", bytes: 10 };
  assert.equal(only({ status: "pending", result: null }), true);
  assert.equal(only({ status: "pending", result: null, arguments: { ref: "ma_a", text_from: 0 } }), true);
  assert.equal(only({ status: "pending", result: null, arguments: { ref: "ma_a", text_from: 8000 } }), false);
  assert.equal(only({ result: result([image]) }), true);
  assert.equal(only({ result: result([image, image]) }), true);
  assert.equal(only({ result: result([image, { ref: "ma_b", error: "gone" }]) }), false);
  assert.equal(only({ result: result([image], { omitted: 3 }) }), false);
  assert.equal(only({ result: JSON.stringify({ ref: "TASK-1", images: 0, note: "none attached" }) }), false);
  assert.equal(only({ result: "words from a file" }), false);
  assert.equal(only({ result: null, error: true }), false);
  assert.equal(returnsPictures("attachment_get"), true);
  assert.equal(returnsPictures("Bash"), false);
});

test("a Read is a picture card by its file name, for both of its tool names", () => {
  const attachments = [{ assetId: "ma_a", kind: "image", mimeType: "image/png", urls: { original: "/x" } }];
  for (const [name, arg] of [["Read", "file_path"], ["image_view", "path"]]) {
    const read = (path: string | undefined, call: Partial<ToolActivityCall> = {}) =>
      holdsOnlyPictures({ key: "k", name, arguments: path ? { [arg]: path } : {}, status: "completed", result: "[image]", attachments, ...call } as unknown as ToolActivityCall);
    const running = { status: "pending", result: null, attachments: undefined } as const;
    assert.equal(returnsPictures(name), true, name);
    for (const path of ["/a/b.png", "/a/b.JPG", "/a/b.jpeg", "/a/b.webp", "/a/b.gif"]) {
      assert.equal(read(path, running), true, path);
      assert.equal(read(path), true, path);
    }
    for (const path of ["/a/b.ts", "/a/b.svg", "/a/b.pdf", "/a/png", "/a/b.png.txt"]) {
      assert.equal(read(path, running), false, path);
      assert.equal(read(path, { attachments: undefined, result: "text" }), false, path);
    }
    assert.equal(read("/a/b.png", { attachments: undefined }), false, "the picture was not kept");
    assert.equal(read("/a/b.png", { error: true }), false, "failed");
    assert.equal(read(undefined, { ...running, argsSeq: 0 }), "unsure");
    assert.equal(read("/a/b.p", { ...running, argsSeq: 1 }), "unsure");
    assert.equal(read("/a/b.png", { ...running, argsSeq: 2 }), true);
    assert.equal(read("/a/b.p", { attachments: undefined, result: null, argsSeq: 1 }), false, "stopped while written");
  }
});

test("footers are keyed by the tool's own name, whatever server prefix it has", () => {
  for (const name of Object.keys(TOOL_FOOTERS)) {
    assert.equal(toolFooterId(name), name);
    assert.equal(toolFooterId(`mcp__other__${name}`), name);
  }
  assert.equal(TOOL_FOOTERS[toolFooterId("Read")], undefined);
});

test("header detail reads the argument the registry names", () => {
  assert.equal(detail("Edit", { file_path: "/a/b.ts" }), "/a/b.ts");
  assert.equal(detail("image_view", { file_path: "/a/b.png" }), "/a/b.png");
  assert.equal(detail("Glob", { pattern: "**/*.ts" }), "**/*.ts");
  assert.equal(detail("WebFetch", { url: "https://example.test" }), "https://example.test");
  assert.equal(detail("web_search", { query: "example" }), "example");
  assert.equal(detail("Skill", { skill: "example" }), "example");
  assert.equal(detail("Grep", { pattern: "x", path: "src" }), "/x/ in src");
});
