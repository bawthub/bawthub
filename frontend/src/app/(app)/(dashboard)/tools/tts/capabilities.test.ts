import assert from "node:assert/strict";
import test from "node:test";

import { readCapabilities } from "./capabilities";

test("an error response surfaces the real failure instead of fake capabilities", async () => {
  await assert.rejects(
    readCapabilities(Response.json({ detail: "admin only" }, { status: 403 })),
    /TTS capabilities failed \(403\): admin only/,
  );
  await assert.rejects(readCapabilities(new Response("boom", { status: 502 })), /\(502\): boom/);
});

test("a successful response is the capabilities object", async () => {
  const caps = await readCapabilities(Response.json({ mode: "gpu", mode_source: "env", restart_configured: true }));
  assert.equal(caps.restart_configured, true);
});
