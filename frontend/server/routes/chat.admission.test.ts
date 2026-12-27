import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { refusalFromWarnings } from "@/lib/systemGate";
import { BACKEND_UNAVAILABLE } from "@/lib/backendUnavailable";

let proxyChatEventLine: typeof import("./chat").proxyChatEventLine;

// userGuard (TASK-1337) has already resolved the request user.
const app = new Hono<AppEnv>();
app.use("*", async (c, next) => { setRequestUser(c, { id: "operator", email: null, via: "picker" }); await next(); });
before(async () => {
  const chat = await import("./chat");
  proxyChatEventLine = chat.proxyChatEventLine;
  app.route("/", chat.chatRoutes);
});

const receipt = {
  object: "chat.completion.queued", delivery_id: "delivery-1",
  turn_id: "turn-1", user_message_id: "user-1", assistant_message_id: "assistant-1",
};
const comment = `: llm-bawt-admission ${JSON.stringify(receipt)}`;

test("only the negotiated admission comment becomes the existing UI's receipt", () => {
  assert.equal(proxyChatEventLine(comment), `data: ${JSON.stringify(receipt)}`);
  assert.equal(proxyChatEventLine(": keepalive"), ": keepalive");
  assert.equal(proxyChatEventLine('data: {"choices":[]}'), 'data: {"choices":[]}');
});

test("negotiated extension comments become the data frames the chat UI consumes", () => {
  const warning = { object: "service.warning", model: "m", warnings: ["model fallback: x -> y"] };
  assert.equal(
    proxyChatEventLine(`: llm-bawt-event ${JSON.stringify(warning)}`),
    `data: ${JSON.stringify(warning)}`,
  );
  // Only the exact negotiated prefixes are translated.
  assert.equal(proxyChatEventLine(": llm-bawt-eventual {}"), ": llm-bawt-eventual {}");
});

test("comment-mode stream reaches the chat UI as the legacy frames, in order", async () => {
  const chunk = (delta: Record<string, unknown>) => JSON.stringify({
    id: "c", object: "chat.completion.chunk", created: 1, model: "m",
    choices: [{ index: 0, delta, finish_reason: null }],
  });
  const frames = [
    { wire: `data: ${chunk({ role: "assistant", content: "a" })}`, ui: `data: ${chunk({ role: "assistant", content: "a" })}` },
    { wire: `: llm-bawt-event ${chunk({ reasoning_content: "r" })}`, ui: `data: ${chunk({ reasoning_content: "r" })}` },
    { wire: `data: ${chunk({ content: "b" })}`, ui: `data: ${chunk({ content: "b" })}` },
    { wire: "data: [DONE]", ui: "data: [DONE]" },
  ];
  const upstream = frames.map((f) => `${f.wire}\n\n`).join("");
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    return new Response(upstream, { headers: { "Content-Type": "text/event-stream" } });
  });
  try {
    const response = await app.request("/api/chat", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hello" }], botId: "test", user: "operator" }),
    });
    assert.equal(await response.text(), frames.map((f) => `${f.ui}\n\n`).join(""));
  } finally {
    fetchMock.mock.restore();
  }
});

test("public stream errors map to existing chat warning UX without a success trailer", () => {
  const transformed = JSON.parse(proxyChatEventLine(
    'data: {"error":{"message":"bridge failed","type":"server_error"}}',
  ).slice(6));
  assert.deepEqual(transformed, {
    object: "service.warning", warnings: ["request_failed: bridge failed"],
  });
});

test("an error llm-bawt made from its own warning goes back verbatim, so a freeze reads as a refusal", () => {
  // chat_response_adapter.py: service.warning "request_failed: …" → error.message, unchanged.
  const frozen = "request_failed: system_frozen: deploy window (until 2026-10-26T22:54:38+00:00)";
  const warningOf = (message: string) =>
    JSON.parse(proxyChatEventLine(`data: ${JSON.stringify({ error: { message, type: "server_error", code: 502 } })}`).slice(6)).warnings;
  assert.deepEqual(warningOf(frozen), [frozen]);
  assert.deepEqual(refusalFromWarnings(warningOf(frozen)), {
    code: "system_frozen", reason: "deploy window", until: new Date("2026-10-26T22:54:38Z"),
  });
  assert.deepEqual(warningOf("stream_interrupted: bridge lost"), ["stream_interrupted: bridge lost"]);
});

test("a send carries the browser's time zone to llm-bawt, and only when it sent one", async () => {
  const zones: unknown[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/health") return Response.json({ status: "ok" });
    zones.push(JSON.parse(String(init?.body)).time_zone);
    return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  });
  try {
    for (const extra of [{ time_zone: "Europe/Paris" }, {}]) {
      const response = await app.request("/api/chat", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "hello" }], botId: "test", user: "operator", ...extra }),
      });
      await response.text();
    }
    assert.deepEqual(zones, ["Europe/Paris", undefined]);
  } finally {
    fetchMock.mock.restore();
  }
});

test("new Hono preserves a legacy backend's ordinary receipt", async () => {
  const legacy = `data: ${JSON.stringify(receipt)}\n\ndata: [DONE]\n\n`;
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    return new Response(legacy, { headers: { "Content-Type": "text/event-stream" } });
  });
  try {
    const response = await app.request("/api/chat", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hello" }], botId: "test", user: "operator" }),
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), legacy);
  } finally {
    fetchMock.mock.restore();
  }
});

test("chat proxy negotiates queue comments and cancels its upstream observer", async () => {
  let upstreamCancelled = false;
  let negotiation: string | null = null;
  let extensions: string | null = null;
  let responseMode: string | null = null;
  const encoder = new TextEncoder();
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    negotiation = new Headers(init?.headers).get("X-LLM-Bawt-Admission-Events");
    extensions = new Headers(init?.headers).get("X-LLM-Bawt-Extension-Events");
    responseMode = new Headers(init?.headers).get("X-LLM-Bawt-Response-Mode");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`${comment}\n\n`));
      },
      cancel() {
        upstreamCancelled = true;
      },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  });
  try {
    const response = await app.request("/api/chat", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hello" }], botId: "test", user: "operator" }),
    });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const first = await reader.read();
    const second = await reader.read();
    assert.equal(
      new TextDecoder().decode(first.value) + new TextDecoder().decode(second.value),
      `data: ${JSON.stringify(receipt)}\n\n`,
    );
    await reader.cancel();
    assert.equal(negotiation, "comment");
    assert.equal(extensions, "comment");
    assert.equal(responseMode, "openai");
    assert.equal(upstreamCancelled, true);
  } finally {
    fetchMock.mock.restore();
  }
});

test("a chat request llm-bawt never got is a server outage, not one request's error", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  });
  try {
    const response = await app.request("/api/chat", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hello" }], botId: "test", user: "operator" }),
    });
    const body = await response.json() as { code: string; error: string };
    assert.equal(response.status, 503);
    assert.equal(body.code, BACKEND_UNAVAILABLE, "one Reconnecting notice, no raw error");
    assert.equal(body.error, "app_unreachable", "the page still holds the message");
  } finally {
    fetchMock.mock.restore();
  }
});
