import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePushNotification } from "./pushNotifications";

const valid = {
  pushId: "0123456789abcdef0123456789abcdef", botId: "nova", userId: "operator",
  title: "Nova: Deploy", message: "Deploy failed on echo", urgency: "high",
  link: "/tasks?x=1", result: "sent",
};

test("a delivered push becomes one bell row keyed on its push id", () => {
  assert.deepEqual(parsePushNotification(valid), {
    entityId: "operator", botId: "nova", turnId: "push-0123456789abcdef0123456789abcdef",
    title: "Nova: Deploy", body: "Deploy failed on echo", severity: "WARNING", kind: "push",
    metadata: { type: "push", pushId: valid.pushId, urgency: "high", result: "sent", link: "/tasks?x=1" },
  });
});

test("normal urgency is INFO, partial delivery counts, link is optional", () => {
  const row = parsePushNotification({ ...valid, urgency: "normal", result: "partial:ha_error:500", link: null });
  assert.ok(!("error" in row));
  assert.equal(row.severity, "INFO");
  assert.equal(row.metadata.result, "partial:ha_error:500");
  assert.equal(row.metadata.link, null);
});

test("a reminder and a notice are recorded before their push", () => {
  for (const [result, pushId] of [
    ["reminder", valid.pushId], ["notice", "memory-update:3c70fba1-25db-4642-bfb7-5b9f19da9ec8"],
  ]) {
    const row = parsePushNotification({ ...valid, result, pushId });
    assert.ok(!("error" in row));
    assert.equal(row.metadata.result, result);
    assert.equal(row.metadata.pushId, pushId);
  }
});

test("undelivered, malformed or off-origin pushes are refused", () => {
  for (const patch of [
    { result: "ha_error:503" }, { result: "suppressed:quiet_hours" }, { result: "refused:private_bot" },
    { urgency: "low" }, { pushId: "" }, { pushId: "bad id!" }, { botId: undefined }, { userId: "" },
    { message: "   " }, { title: "" }, { message: "x".repeat(1001) },
    { link: "https://evil.example/x" }, { link: "//evil.example/x" }, { link: "tasks" },
    { link: "/\\evil.example/x" }, { link: "/tasks\u0000x" }, { link: "/a\nb" },
  ]) {
    assert.ok("error" in parsePushNotification({ ...valid, ...patch }), JSON.stringify(patch));
  }
  assert.ok("error" in parsePushNotification(null));
});

test("lengths count code points like the Python caller, not UTF-16 units", () => {
  const emoji = "\u{1F600}".repeat(1000);
  const row = parsePushNotification({ ...valid, message: emoji });
  assert.ok(!("error" in row));
  assert.ok("error" in parsePushNotification({ ...valid, message: emoji + "x" }));
});
