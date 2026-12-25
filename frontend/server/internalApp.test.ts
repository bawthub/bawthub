// The internal port asks for the service token wherever one is configured,
// whether people sign in or not.
import assert from "node:assert/strict";
import test from "node:test";

const TOKEN = "t".repeat(40);

test("with sign-in off, the internal port still needs the configured token", async () => {
  process.env.DATABASE_URL ??= "postgresql://user:unused@127.0.0.1:1/none";
  process.env.BAWTHUB_SERVICE_TOKEN = TOKEN;
  delete process.env.BAWTHUB_SERVICE_TOKEN_FILE;
  delete process.env.BAWTHUB_AUTH_SESSIONS;
  const { app, internalApp } = await import("./app");
  const ask = (headers: Record<string, string>) =>
    internalApp.request("/internal/tasks/associations/resolve", { method: "POST", body: "{}", headers: { "content-type": "application/json", ...headers } });
  assert.equal((await ask({})).status, 401);
  assert.equal((await ask({ "x-agent-bot-id": "helper" })).status, 401);
  assert.equal((await ask({ authorization: `Bearer ${TOKEN}` })).status, 400, "past the token, the route's own answer");

  // And a page opened at a name nobody configured says what to do about it.
  const page = await app.request("http://evil.example/chat", { headers: { host: "evil.example" } });
  assert.equal(page.status, 403);
  assert.match(await page.text(), /BAWTHUB_ALLOWED_ORIGINS/);
  const api = await app.request("http://evil.example/api/health/live", { headers: { host: "evil.example" } });
  assert.equal((await api.json() as { code: string }).code, "host_refused");
});
