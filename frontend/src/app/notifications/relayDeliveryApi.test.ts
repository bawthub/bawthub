import assert from "node:assert/strict";
import test from "node:test";
import { postRelayDeliveryAction } from "./relayDeliveryApi";

const originalFetch = globalThis.fetch;

test("Retry posts the exact failed delivery ID and accepts an idempotent receipt", async () => {
  let requested = "";
  let method = "";
  try {
    globalThis.fetch = async (input, init) => {
      requested = String(input);
      method = init?.method ?? "";
      return new Response(JSON.stringify({ delivery_id: "delivery-new", status: "QUEUED", duplicate: true }));
    };
    const receipt = await postRelayDeliveryAction("delivery-old", "retry");
    assert.equal(requested, "/api/chat/proxy/v1/inter-bot-deliveries/delivery-old/retry");
    assert.equal(method, "POST");
    assert.deepEqual(receipt, { deliveryId: "delivery-new", status: "QUEUED", duplicate: true });
  } finally { globalThis.fetch = originalFetch; }
});

test("A racing cancellation reports 409 rather than claiming success", async () => {
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ detail: "Delivery already started" }), { status: 409 });
    await assert.rejects(postRelayDeliveryAction("delivery-old", "cancel"), /already started/);
  } finally { globalThis.fetch = originalFetch; }
});

test("An unconfirmed response never claims a retry was queued", async () => {
  try {
    globalThis.fetch = async () => new Response("{}", { status: 202 });
    await assert.rejects(postRelayDeliveryAction("delivery-old", "retry"), /not confirmed/);
  } finally { globalThis.fetch = originalFetch; }
});
