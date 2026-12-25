import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, mock, test } from "node:test";
import { Hono } from "hono";
import { createServiceAuth } from "../middleware/serviceAuth";
import { deriveVoiceProxyToken } from "../lib/auth/voiceProxyToken";

// TASK-2235: the proxy injects its credential only when explicitly configured
// and always strips a caller-supplied copy.
const HEADER = "x-bawthub-voice-proxy-token";
const TOKEN = "p".repeat(40);
const SERVICE = "s".repeat(40);
const DERIVED = deriveVoiceProxyToken(TOKEN);
const tokenFile = join(mkdtempSync(join(tmpdir(), "voice-proxy-")), "token");
writeFileSync(tokenFile, `${TOKEN}\n`);

process.env.BAWTHUB_VOICE_BACKEND_URL = "http://voice-backend:80";

afterEach(() => {
  delete process.env.BAWTHUB_VOICE_PROXY_TOKEN_FILE;
});

async function proxiedHeader(sent?: string): Promise<{ status: number; seen: string | null }> {
  const { voiceProxyRoutes } = await import("./voice-proxy");
  let seen: string | null = null;
  const fetchMock = mock.method(globalThis, "fetch", async (request: Request) => {
    seen = request.headers.get(HEADER);
    return new Response("ok");
  });
  try {
    const response = await voiceProxyRoutes.request("http://tenant.example/api/v1/tts/providers", {
      headers: sent ? { [HEADER]: sent } : {},
    });
    return { status: response.status, seen };
  } finally {
    fetchMock.mock.restore();
  }
}

test("HTTP: configured proxy injects its token and replaces a forged one", async () => {
  process.env.BAWTHUB_VOICE_PROXY_TOKEN_FILE = tokenFile;
  assert.deepEqual(await proxiedHeader(), { status: 200, seen: DERIVED });
  assert.deepEqual(await proxiedHeader("forged".repeat(8)), { status: 200, seen: DERIVED });
  assert.notEqual(DERIVED, TOKEN);
});

test("HTTP: unconfigured (external voice) proxy strips and never injects", async () => {
  assert.deepEqual(await proxiedHeader(), { status: 200, seen: null });
  assert.deepEqual(await proxiedHeader(TOKEN), { status: 200, seen: null });
});

async function proxiedAuthorization(): Promise<{ status: number; auth: string | null; token: string | null }> {
  const { voiceProxyRoutes } = await import("./voice-proxy");
  let auth: string | null = "unset";
  let token: string | null = null;
  const fetchMock = mock.method(globalThis, "fetch", async (request: Request) => {
    auth = request.headers.get("authorization");
    token = request.headers.get(HEADER);
    return new Response("ok");
  });
  try {
    // llm-bawt's own call: the service token and no bot name.
    const app = new Hono().use("*", createServiceAuth({ sessions: false, env: { BAWTHUB_SERVICE_TOKEN: SERVICE } }))
      .route("/", voiceProxyRoutes);
    const response = await app.request(
      "http://tenant.example/api/v1/internal/voice/bots/sample-bot/end-calls",
      { method: "POST", headers: { Authorization: `Bearer ${SERVICE}` } },
    );
    return { status: response.status, auth, token };
  } finally {
    fetchMock.mock.restore();
  }
}

test("HTTP: the caller's Authorization never reaches the voice backend (TASK-3317)", async () => {
  // External voice: no proxy credential, and the bearer is still stripped.
  assert.deepEqual(await proxiedAuthorization(), { status: 200, auth: null, token: null });
  // Configured proxy: the bearer is stripped and the proxy credential stays.
  process.env.BAWTHUB_VOICE_PROXY_TOKEN_FILE = tokenFile;
  assert.deepEqual(await proxiedAuthorization(), { status: 200, auth: null, token: DERIVED });
});

test("HTTP: configured but unreadable token fails closed with 503", async () => {
  process.env.BAWTHUB_VOICE_PROXY_TOKEN_FILE = join(tmpdir(), "missing-voice-proxy-token");
  const result = await proxiedHeader();
  assert.equal(result.status, 503);
  assert.equal(result.seen, null);
});

test("HTTP: the caller's cookie and identity stay here, and the voice backend's cookies are dropped (F157)", async () => {
  const { voiceProxyRoutes } = await import("./voice-proxy");
  let seen: string[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (request: Request) => {
    seen = [...request.headers.keys()];
    return new Response("ok", { headers: { "set-cookie": "session=other", "x-audio-format": "pcm" } });
  });
  try {
    const response = await voiceProxyRoutes.request("http://tenant.example/api/v1/tts/voices", {
      headers: {
        cookie: "session=good", "x-forwarded-email": "alice@example.com", "remote-user": "alice",
        "x-auth-request-email": "alice@example.com", "x-agent-bot-id": "sample-bot",
        "x-forwarded-for": "192.0.2.1", "user-agent": "sample",
      },
    });
    assert.deepEqual(seen.filter((name) => name !== HEADER).sort(), ["user-agent", "x-forwarded-for"]);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("x-audio-format"), "pcm");
  } finally {
    fetchMock.mock.restore();
  }
});
