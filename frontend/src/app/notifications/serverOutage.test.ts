import assert from "node:assert/strict";
import test from "node:test";
import { useNotificationStore } from "./useNotificationStore";
import { clearServerOutage, enterServerOutage, isOutageStatus, isServerOutage, resetServerOutage } from "./serverOutage";

test("an outage raises one notice however many requests fail, and clears itself", () => {
  resetServerOutage();
  useNotificationStore.getState().clear();
  for (let i = 0; i < 5; i++) enterServerOutage();
  assert.equal(isServerOutage(), true);
  assert.equal(useNotificationStore.getState().notifications.filter((n) => n.dedupeKey === "server-outage").length, 1);
  clearServerOutage();
  assert.equal(isServerOutage(), false);
  resetServerOutage();
});

test("gateway and user-directory unavailability are outages; an app's own 503 error is not", () => {
  assert.equal(isOutageStatus(502), true);
  assert.equal(isOutageStatus(504), true);
  assert.equal(isOutageStatus(503, '{"error":"User directory unavailable","code":"user_directory_unavailable"}'), true);
  assert.equal(isOutageStatus(503, "<html>Service Unavailable</html>"), true);
  assert.equal(isOutageStatus(503, '{"error":"TTS backend down"}'), false);
  assert.equal(isOutageStatus(500, ""), false);
});
