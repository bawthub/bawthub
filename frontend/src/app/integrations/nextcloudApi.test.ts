import assert from "node:assert/strict";
import test from "node:test";
import { nextcloudApi, TalkError, talkBindingHealth, talkConnectionLabel, talkDisconnectNotice, type TalkBinding } from "./nextcloudApi";

test("account authorization is not messaging verification", () => {
  assert.equal(talkConnectionLabel({ account_connected: true, delivery_verified: false }), "Account authorized · messaging not verified");
  assert.equal(talkConnectionLabel({ account_connected: false, delivery_verified: false }), "Not connected");
  assert.equal(talkConnectionLabel({ account_connected: true, delivery_verified: true }), "Messaging verified");
});
test("login uses same-origin cookie transport and no client-side credential", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: unknown, options?: RequestInit) => {
    assert.equal(input, "/api/chat/proxy/v1/integrations/nextcloud-talk/login");
    assert.equal(options?.credentials, "same-origin");
    assert.equal(options?.cache, "no-store");
    assert.deepEqual(JSON.parse(String(options?.body)), { instance_url: "https://cloud.example.test" });
    return Response.json({ login_url: "https://cloud.example.test/login/v2/flow/test", expires_in: 600 });
  });
  assert.equal((await nextcloudApi.login("https://cloud.example.test")).expires_in, 600);
});
test("public structured errors preserve actionable diagnostics", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: { code: "admin_required", message: "Use an administrator account." } }, { status: 403 }));
  await assert.rejects(nextcloudApi.bots(), (e: unknown) => e instanceof TalkError && e.code === "admin_required" && e.message === "Use an administrator account.");
});
test("missing backend is explicit, never simulated as connected", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "Not Found" }, { status: 404 }));
  await assert.rejects(nextcloudApi.status(), (e: unknown) => e instanceof TalkError && e.code === "backend_not_ready");
});
test("reconnect posts the pasted secret only in the request body", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: unknown, options?: RequestInit) => {
    assert.equal(input, "/api/chat/proxy/v1/integrations/nextcloud-talk/bindings/test-bot/reconnect");
    assert.equal(options?.method, "POST");
    assert.deepEqual(JSON.parse(String(options?.body)), { user_id: "test-user", actor_id: "operator", room_token: "room123", nextcloud_bot_id: 12, secret: "synthetic-secret" });
    return Response.json({ reconnected: true, outbound_verified: true });
  });
  await nextcloudApi.reconnect("test-bot", { user_id: "test-user", actor_id: "operator", room_token: "room123", nextcloud_bot_id: 12, secret: "synthetic-secret" });
});
test("bootstrap reveal and completion use no-store requests on the binding endpoints", async (t) => {
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: unknown, options?: RequestInit) => {
    seen.push(String(input));
    assert.equal(options?.cache, "no-store");
    return String(input).endsWith("/complete")
      ? Response.json({ reconnected: true, outbound_verified: true })
      : Response.json({ bot_id: "test-bot", room_token: "room123", secret: "synthetic-generated", commands: ["occ talk:bot:list"], notes: [] });
  });
  const base = "/api/chat/proxy/v1/integrations/nextcloud-talk/bindings/test-bot/bootstrap";
  assert.equal((await nextcloudApi.bootstrap("test-bot", { user_id: "test-user", actor_id: "operator", room_token: "room123", webhook_url: "https://hub.example.test/webhook/nextcloud", bot_name: "Test" })).secret, "synthetic-generated");
  await nextcloudApi.completeBootstrap("test-bot", 34);
  assert.deepEqual(seen, [base, `${base}/complete`]);
});
test("local disconnect uses only the mapping endpoint", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: unknown, options?: RequestInit) => {
    assert.equal(input, "/api/chat/proxy/v1/integrations/nextcloud-talk/bindings/test-bot");
    assert.equal(options?.method, "DELETE");
    return Response.json({ disconnected: true, remote_rooms_preserved: true });
  });
  await nextcloudApi.disconnectBinding("test-bot");
});

const binding = (over: Partial<TalkBinding>): TalkBinding => ({ bot_id: "test-bot", room_token: "room123", nextcloud_bot_id: 12, enabled: true,
  has_signing_secret: true, state: "mapped_unverified", inbound_verified: false, outbound_verified: false, identity_mapped: true, ...over });
test("per-room health never claims both ways from an outbound check alone", () => {
  assert.equal(talkBindingHealth(binding({ state: "verified" })).tone, "ok");
  assert.match(talkBindingHealth(binding({ state: "awaiting_inbound", outbound_verified: true })).label, /confirm incoming/);
  assert.equal(talkBindingHealth(binding({ state: "outbound_failing" })).tone, "bad");
  assert.match(talkBindingHealth(binding({ state: "verified", identity_mapped: false })).label, /Reconnect/);
});
test("a failed remote bot-disable is reported as incomplete", () => {
  assert.equal(talkDisconnectNotice({ disconnected: true, remote_disabled: true, remote_status: "disabled" }).complete, true);
  const failed = talkDisconnectNotice({ disconnected: true, remote_disabled: false, remote_status: "failed",
    remote_message: "Nextcloud was unreachable.", manual_command: "occ talk:bot:remove 12 room123" });
  assert.equal(failed.complete, false);
  assert.match(failed.text, /still enabled in Nextcloud.*unreachable.*occ talk:bot:remove 12 room123/);
});
test("the app server's own refusal shows its sentence", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "Only an admin can do this", code: "admin_required", detail: "Only an admin can do this" }, { status: 403 }));
  await assert.rejects(nextcloudApi.bots(), (e: unknown) => e instanceof TalkError && e.code === "admin_required" && e.message === "Only an admin can do this");
});
