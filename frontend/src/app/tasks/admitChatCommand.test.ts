import assert from "node:assert/strict";
import test from "node:test";
import { admitChatCommand } from "./admitChatCommand";

const input = { botId: "fixture-bot", userId: "fixture-user", content: "/new" };
const receipt = {
  object: "chat.completion.queued", turn_id: "t", user_message_id: "u",
  assistant_message_id: "a", delivery_id: "d",
};

/** A stream that sends `frames`, then stays open until cancelled or, like
 * real fetch, errors when the request signal aborts. */
function openStream(frames: string[], onCancel: () => void, signal?: AbortSignal | null) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
    },
    cancel: onCancel,
  });
}

test("resolves at admission without waiting for the command to finish", async () => {
  let cancelled = false;
  let sent: { url: string; body: Record<string, unknown> } | null = null;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent = { url, body: JSON.parse(String(init.body)) };
    return new Response(openStream(
      [`data: ${JSON.stringify(receipt)}\n\n`], () => { cancelled = true; }, init.signal,
    ));
  }) as unknown as typeof fetch;

  // The stream never finishes, so only the admission frame can return true.
  assert.equal(await admitChatCommand({ ...input, timeoutMs: 500 }, fetchImpl), true);
  assert.equal(cancelled, true);
  assert.equal(sent!.url, "/api/chat");
  assert.deepEqual(sent!.body.messages, [{ role: "user", content: "/new" }]);
  assert.equal(sent!.body.botId, "fixture-bot");
  assert.equal(sent!.body.user, "fixture-user");
});

test("reports a failed command", async () => {
  const failed = { object: "service.warning", warnings: ["request_failed: bot offline"] };
  const fetchImpl = (async () => new Response(
    openStream([`data: ${JSON.stringify(failed)}\n\n`], () => {}),
  )) as unknown as typeof fetch;
  assert.equal(await admitChatCommand(input, fetchImpl), false);
});

test("a failure warning before admission is a failed command, even when the stream then just ends", async () => {
  // The chat proxy passes llm-bawt's categorized warnings through verbatim (TASK-1233).
  for (const warning of ["request_failed: system_frozen: deploy", "stream_interrupted: bridge lost"]) {
    const frame = `data: ${JSON.stringify({ object: "service.warning", warnings: [warning] })}\n\n`;
    const fetchImpl = (async () => new Response(frame)) as unknown as typeof fetch;
    assert.equal(await admitChatCommand(input, fetchImpl), false, warning);
  }
  // An advisory warning is not a failure.
  const advisory = `data: ${JSON.stringify({ object: "service.warning", warnings: ["model fallback: x -> y"] })}\n\n`;
  const fetchImpl = (async () => new Response(advisory)) as unknown as typeof fetch;
  assert.equal(await admitChatCommand(input, fetchImpl), true);
});

test("gives up when admission never arrives", async () => {
  const fetchImpl = (async (_url: string, init: RequestInit) => new Response(
    openStream([": keep-alive\n\n"], () => {}, init.signal),
  )) as unknown as typeof fetch;
  assert.equal(await admitChatCommand({ ...input, timeoutMs: 20 }, fetchImpl), false);
});

test("an HTTP error is a failed command", async () => {
  const fetchImpl = (async () => new Response("nope", { status: 409 })) as unknown as typeof fetch;
  assert.equal(await admitChatCommand(input, fetchImpl), false);
});
