import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ToolActivityCall } from "./activity/agentActivity";
import { fetchPreviewText, firstLines, isPlaygroundSendName, playgroundReceipt, previewable } from "./playgroundCard";

const ID = "pg_01M76DH46VMKN4NF91W58NMQAT";

function call(over: Partial<ToolActivityCall>): ToolActivityCall {
  return {
    id: "t1", index: 0, iteration: 0, name: "mcp__bawthub__playground_send",
    arguments: { bot_id: "Nyx", title: "From args", note: "n" },
    result: JSON.stringify({ id: ID, kind: "html", size_bytes: 10, status: "unopened", title: "Page", sender_bot_id: "nyx" }),
    status: "completed", ...over,
  } as ToolActivityCall;
}

describe("playground chat card", () => {
  it("recognizes Claude and Codex tool names only", () => {
    assert.equal(isPlaygroundSendName("mcp__bawthub__playground_send"), true);
    assert.equal(isPlaygroundSendName("playground_send"), true);
    assert.equal(isPlaygroundSendName("mcp__bawthub__playground_list"), false);
  });

  it("reads the receipt, falling back to the call arguments", () => {
    assert.deepEqual(playgroundReceipt(call({})), { id: ID, kind: "html", title: "Page", note: "n", senderBotId: "nyx" });
    const old = call({ result: { content: [{ type: "text", text: JSON.stringify({ id: ID, kind: "image" }) }] } });
    assert.deepEqual(playgroundReceipt(old), { id: ID, kind: "image", title: "From args", note: "n", senderBotId: "nyx" });
  });

  it("shows nothing for errors, pending calls or bad ids", () => {
    assert.equal(playgroundReceipt(call({ error: true })), null);
    assert.equal(playgroundReceipt(call({ status: "pending" })), null);
    assert.equal(playgroundReceipt(call({ result: JSON.stringify({ error: "caller_unverified" }) })), null);
    assert.equal(playgroundReceipt(call({ result: JSON.stringify({ id: "../x", kind: "html" }) })), null);
  });

  it("previews only image and text kinds, a few lines of text", () => {
    assert.equal(["image", "html", "markdown", "text"].every((k) => previewable(k as never)), true);
    assert.equal(previewable("pdf"), false);
    assert.equal(firstLines("a\n\nb\nc\nd\ne\nf\ng\n"), "a\nb\nc\nd\ne\nf");
  });
});

describe("fetchPreviewText", () => {
  const withFetch = async (status: number, run: () => Promise<void>) => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response(status === 200 ? "hi" : "", { status })) as typeof fetch;
    try { await run(); } finally { globalThis.fetch = real; }
  };
  it("settles gone or unpreviewable as null", async () => {
    for (const status of [404, 410, 415]) await withFetch(status, async () => assert.equal(await fetchPreviewText("pg_x"), null));
  });
  it("throws on transient failures so the query retries", async () => {
    await withFetch(503, async () => { await assert.rejects(fetchPreviewText("pg_x")); });
  });
});

describe("viewerBox for split chats", () => {
  it("covers a stacked pane's own half and leaves full panes to the window", async () => {
    const { viewerBox } = await import("../(app)/(dashboard)/playground/PlaygroundViewer");
    assert.deepEqual(viewerBox({ left: 0, width: 1280, top: 400, height: 400 }, 1280, 800),
      { left: 0, width: 1280, top: 400, height: 400 });
    assert.deepEqual(viewerBox({ left: 640, width: 640, top: 0, height: 800 }, 1280, 800), { left: 640, width: 640 });
    assert.equal(viewerBox({ left: 0, width: 1280, top: 0, height: 800 }, 1280, 800), null);
  });
});
