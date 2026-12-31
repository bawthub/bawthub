/** TASK-4735: what a save and an edit send to the secret store. */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { BOT_SECRET_NAME, editBotSecret, MAX_PURPOSE, saveBotSecret, secretNameFrom, SecretNameTaken } from "./botSecrets";

function sent(t: TestContext) {
  const calls: Array<{ method?: string; body: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
    calls.push({ method: init?.method, body: JSON.parse(String(init?.body)) });
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  });
  return calls;
}

test("a save says what the secret is for and which bot asked", async (t) => {
  const calls = sent(t);
  await saveBotSecret("api-key", "v", "1h", { purpose: ` ${"x".repeat(MAX_PURPOSE + 5)}`, askedBy: "helper" });
  await saveBotSecret("api-key", "v", "never", { purpose: " ", askedBy: null });
  assert.deepEqual(calls, [
    { method: "PUT", body: { value: "v", expires_in_seconds: 3600, purpose: "x".repeat(MAX_PURPOSE), asked_by: "helper" } },
    { method: "PUT", body: { value: "v" } },
  ]);
});

test("an edit leaves the expiry alone unless one is picked", async (t) => {
  const calls = sent(t);
  await editBotSecret("api-key", { value: "v" });
  await editBotSecret("api-key", { value: "v", expiry: "never" });
  await editBotSecret("api-key", { purpose: " " });
  assert.deepEqual(calls, [
    { method: "PATCH", body: { value: "v" } },
    { method: "PATCH", body: { value: "v", expires_in_seconds: null } },
    { method: "PATCH", body: { purpose: "" } },
  ]);
});

test("a name in use is refused in words, and only a new secret asks for that", async (t) => {
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
    assert.equal(JSON.parse(String(init?.body)).create_only, true);
    return Response.json({ detail: "exists" }, { status: 409 });
  });
  await assert.rejects(saveBotSecret("api-key", "v", "never", { createOnly: true }),
    (error: Error) => error instanceof SecretNameTaken && /already a secret named api-key/.test(error.message));
});

test("a name comes from the purpose, whole words only, and is always valid", () => {
  assert.equal(secretNameFrom("Post release notes to the wiki"), "post-release-notes-to-the-wiki");
  assert.equal(secretNameFrom("  Café’s Wi-Fi! "), "cafe-s-wi-fi");
  assert.equal(secretNameFrom("日本語"), "");
  for (const long of ["word ".repeat(40), "x".repeat(200)]) assert.match(secretNameFrom(long), BOT_SECRET_NAME);
  assert.ok(secretNameFrom("word ".repeat(40)).endsWith("-word"));
});
