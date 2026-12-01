import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser } from "../lib/identity/requestUser";
import { refusalFromWarnings } from "@/lib/systemGate";

let proxyChatEventLine: typeof import("./chat").proxyChatEventLine;
const notificationDb = { upsert: async (_args: unknown): Promise<unknown> => ({}) };

// userGuard (TASK-1337) has already resolved the request user.
const app = new Hono<AppEnv>();
app.use("*", async (c, next) => { setRequestUser(c, { id: "operator", email: null, via: "picker" }); await next(); });
before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: { botReplyNotification: notificationDb } } });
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

test("turn-complete notifications read only the canonical turn-log URL, with best-effort previews", { timeout: 3000 }, async () => {
  const preview = "x".repeat(300);
  const cases = [
    { read: () => Response.json({ response_preview: ` ${preview} ` }), expected: preview.slice(0, 280) },
    { read: () => new Response("not found", { status: 404 }), expected: null },
    { read: () => Response.json({ response_preview: " " }), expected: null },
    { read: () => new Response("invalid json"), expected: null },
    { read: () => { throw new TypeError("unreachable"); }, expected: null },
  ];
  for (const scenario of cases) {
    const turnPaths: string[] = [];
    let recorded!: (value: unknown) => void;
    const notification = new Promise<unknown>((resolve) => { recorded = resolve; });
    const upsert = mock.method(notificationDb, "upsert", async (args: unknown) => {
      recorded(args);
      return {} as never;
    });
    const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === "/health") return Response.json({ status: "ok" });
      if (url.pathname.startsWith("/v1/turn")) {
        turnPaths.push(url.pathname);
        return scenario.read();
      }
      const event = { _type: "turn_complete", turn_id: "turn/one", bot_id: "test", status: "completed" };
      return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      });
    });
    try {
      const response = await app.request("/api/chat", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "hello" }], botId: "test", user: "operator" }),
      });
      assert.equal(response.status, 200);
      await response.text();
      const args = await notification as { create: { body: string | null }; update: { body: string | null } };
      assert.equal(args.create.body, scenario.expected);
      assert.equal(args.update.body, scenario.expected);
      assert.deepEqual(turnPaths, ["/v1/turn-logs/turn%2Fone"]);
      assert.equal(upsert.mock.callCount(), 1);
    } finally {
      fetchMock.mock.restore();
      upsert.mock.restore();
    }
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
