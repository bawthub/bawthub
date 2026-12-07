// TASK-2897: in enroll mode the internal port has no service-auth middleware,
// so the introspection route must check the service token itself; otherwise
// every MCP client is refused (llm-bawt sees 401 → introspection_unavailable).
import assert from "node:assert/strict";
import test from "node:test";
import { hashPersonalToken } from "../lib/auth/personalTokens";
import type { AuthRuntime } from "../lib/auth/runtime";
import { createMcpIntrospectRoutes } from "./internal-mcp-introspect";

const SERVICE_TOKEN = "s".repeat(40);
const PERSONAL = "bhpat_sample-token";

function post(authorization?: string) {
  const runtime = {
    deployment: { sessions: true, enroll: true, mcpResources: ["https://mcp.example.test/mcp"] },
    getAuth: async () => ({}),
  } as unknown as AuthRuntime;
  const db = {
    authPersonalToken: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) =>
        where.tokenHash === hashPersonalToken(PERSONAL)
          ? { id: "tok-1", userId: "u-1", revokedAt: null, lastUsedAt: new Date() }
          : null,
      update: async () => ({}),
    },
    authUser: { findUnique: async () => ({ entityId: "sample-user", banned: false }) },
  };
  const app = createMcpIntrospectRoutes(runtime, () => db as never);
  return app.request("/internal/auth/mcp-introspect", {
    method: "POST",
    headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
    body: JSON.stringify({ token: PERSONAL }),
  });
}

function withServiceToken(fn: () => Promise<void>) {
  return async () => {
    const saved = { file: process.env.BAWTHUB_SERVICE_TOKEN_FILE, token: process.env.BAWTHUB_SERVICE_TOKEN };
    delete process.env.BAWTHUB_SERVICE_TOKEN_FILE;
    process.env.BAWTHUB_SERVICE_TOKEN = SERVICE_TOKEN;
    try {
      await fn();
    } finally {
      if (saved.file === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN_FILE;
      else process.env.BAWTHUB_SERVICE_TOKEN_FILE = saved.file;
      if (saved.token === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN;
      else process.env.BAWTHUB_SERVICE_TOKEN = saved.token;
    }
  };
}

test("enroll mode: a caller with the service token gets an answer", withServiceToken(async () => {
  const res = await post(`Bearer ${SERVICE_TOKEN}`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { active: boolean };
  assert.equal(body.active, true);
}));

test("enroll mode: no or wrong service token is refused", withServiceToken(async () => {
  assert.equal((await post()).status, 401);
  assert.equal((await post("Bearer wrong-token-wrong-token-wrong-token-x")).status, 401);
}));
