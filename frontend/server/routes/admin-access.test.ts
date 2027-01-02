import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { setRequestUser, setSignInStatus } from "../lib/identity/requestUser";
import { mayUse, routeGuard } from "../middleware/routeGuard";
import { adminAccessRoutes } from "./admin-access";

const ask = async (isAdmin: boolean) => {
  const app = new Hono<AppEnv>();
  app.use("/api/*", async (c, next) => {
    // Stands in for userGuard.
    setSignInStatus(c, "user");
    setRequestUser(c, { id: "alice", via: "session", email: null, role: isAdmin ? "admin" : "user" });
    // One flag speaks for all of these, so they must stay under one rule.
    const others = ["POST /api/media/models", "PATCH /api/media/models/1", "DELETE /api/media/models/1", "POST /api/media/local-video/model/install",
      "DELETE /api/media/local-video/model", "PUT /api/llm/models/catalog/models/x", "PATCH /api/llm/profiles/bot/sample", "POST /api/llm/models/ollama/pulls",
      // Settings: MCP servers, Host access, Context, Integrations and their accounts, voices, and adding a repo.
      "POST /api/chat/proxy/v1/integrations/mcp-servers", "PUT /api/chat/proxy/v1/integrations/mcp-servers/docs/grants", "POST /api/chat/ops/host-access",
      "DELETE /api/chat/ops/host-access/1", "POST /api/chat/ops/helper-pcs/pairing", "PATCH /api/chat/ops/helper-pcs/1", "DELETE /api/chat/ops/helper-pcs/1", "PUT /api/chat/proxy/v1/integrations/email/credentials", "DELETE /api/chat/proxy/v1/integrations/email",
      "GET /api/chat/proxy/v1/integrations/google-keep/keep/notes", "GET /api/v1/tts/admin/config", "POST /api/repos"];
    for (const line of others) assert.equal(mayUse(c, ...line.split(" ") as [string, string]), isAdmin, line);
    await next();
  });
  app.use("/api/*", routeGuard);
  app.route("/", adminAccessRoutes);
  return (await app.request("/api/admin-access")).json();
};

test("anyone may ask; only an admin is told they are one", async () => {
  assert.deepEqual(await ask(true), { isAdmin: true });
  assert.deepEqual(await ask(false), { isAdmin: false });
});
