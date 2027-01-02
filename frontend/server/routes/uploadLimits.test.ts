import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";

const app = new Hono<AppEnv>();
const assets = fs.mkdtempSync(path.join(os.tmpdir(), "upload-limits-"));
after(() => fs.rmSync(assets, { recursive: true }));
before(async () => {
  process.env.AVATAR_ASSETS_DIR = assets;
  mock.module("../lib/prisma", { namedExports: { prisma: {} } });
  app.route("/", (await import("./uploads")).uploadRoutes);
  app.route("/", (await import("./avatar")).avatarRoutes);
  app.route("/", (await import("./feedback")).feedbackRoutes);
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

for (const { name, method, path: url, max, error } of [
  { name: "image upload", method: "POST", path: "/api/uploads", max: 15, error: "File too large (max 10MB)" },
  { name: "model photo", method: "POST", path: "/api/avatar/model-photos", max: 15, error: "File too large (max 10MB)" },
  { name: "avatar", method: "POST", path: "/api/avatar/models?filename=Owl.vrm", max: 100, error: "That file is larger than 100 MB, the most an avatar can be. Ask for a smaller export." },
  { name: "motion recording", method: "POST", path: "/api/feedback/motion-recordings", max: 40, error: "Recording is missing or too large" },
]) {
  test(`an oversized ${name} is refused while it is still arriving`, async () => {
    const { body, sent } = endless();
    const res = await app.request(url, { method, body, duplex: "half" } as RequestInit);
    assert.equal(res.status, 413);
    const answer = await res.json() as { error?: string };
    assert.equal(answer.error, error);
    assert.ok(sent() <= (max + 3) * MB, `read ${sent() / MB} MB`);
  });

  test(`an oversized ${name} that declares its size is refused unread`, async () => {
    const { body, sent } = endless();
    const res = await app.request(url, {
      method, body, duplex: "half", headers: { "content-length": String((max + 1) * MB) },
    } as RequestInit);
    assert.equal(res.status, 413);
    assert.ok(sent() <= MB, `read ${sent() / MB} MB`);
  });
}
