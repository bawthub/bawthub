import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";

const app = new Hono<AppEnv>();
before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: {} } });
  app.route("/", (await import("./remaining")).remainingRoutes);
  app.route("/", (await import("./feedback")).feedbackRoutes);
  app.route("/", (await import("./avatar-live")).avatarLiveRoutes);
});

const MB = 1024 * 1024;

/** A body that never ends, so only a limit applied while reading can answer. */
function endless(): { body: ReadableStream<Uint8Array>; sent: () => number } {
  let sent = 0;
  return {
    sent: () => sent,
    body: new ReadableStream({
      pull(controller) { sent += MB; controller.enqueue(new Uint8Array(MB)); },
    }),
  };
}

for (const { name, method, path, max, error } of [
  { name: "image upload", method: "POST", path: "/api/uploads", max: 15, error: "File too large (max 10MB)" },
  { name: "model photo", method: "POST", path: "/api/avatar/model-photos", max: 15, error: "File too large (max 10MB)" },
  { name: "motion recording", method: "POST", path: "/api/feedback/motion-recordings", max: 40, error: "Recording is missing or too large" },
  { name: "portrait", method: "PUT", path: "/api/avatar-live/portraits/helper", max: 15, error: "portrait must be an image up to 15 MB" },
]) {
  test(`an oversized ${name} is refused while it is still arriving`, async () => {
    const { body, sent } = endless();
    const res = await app.request(path, { method, body, duplex: "half" } as RequestInit);
    assert.equal(res.status, 413);
    const answer = await res.json() as { error?: string; detail?: string };
    assert.equal(answer.error ?? answer.detail, error);
    assert.ok(sent() <= (max + 3) * MB, `read ${sent() / MB} MB`);
  });

  test(`an oversized ${name} that declares its size is refused unread`, async () => {
    const { body, sent } = endless();
    const res = await app.request(path, {
      method, body, duplex: "half", headers: { "content-length": String((max + 1) * MB) },
    } as RequestInit);
    assert.equal(res.status, 413);
    assert.ok(sent() <= MB, `read ${sent() / MB} MB`);
  });
}
