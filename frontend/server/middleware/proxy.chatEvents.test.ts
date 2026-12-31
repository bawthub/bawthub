import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { proxyRoutes } from "./proxy";

const app = new Hono();
app.route("/", proxyRoutes);
const ASKED = { "X-LLM-Bawt-Extension-Events": "comment", "X-LLM-Bawt-Admission-Events": "comment", "X-LLM-Bawt-Turn-Events": "comment" };

test("a chat request keeps the events its caller asked for, and no other llm-bawt header", async (t) => {
  let sent = new Headers();
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, options?: RequestInit) => {
    if (new URL(String(input)).pathname === "/health") return Response.json({ status: "ok" });
    sent = new Headers(options?.headers);
    return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  });
  const send = (path: string) => app.request(path, {
    method: "POST", body: JSON.stringify({ messages: [] }),
    headers: { "Content-Type": "application/json", ...ASKED, "X-LLM-Bawt-Inspection-Admission": "{}" },
  });
  await send("/api/llm/chat/completions");
  for (const name of Object.keys(ASKED)) assert.equal(sent.get(name), "comment", name);
  assert.equal(sent.get("X-LLM-Bawt-Inspection-Admission"), null);
  await send("/api/llm/jobs/runs");
  for (const name of Object.keys(ASKED)) assert.equal(sent.get(name), null, name);
});
