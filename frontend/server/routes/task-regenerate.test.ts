import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock } from "node:test";
import type { Hono } from "hono";
import type { AppEnv } from "../lib/env";

let app: Hono<AppEnv>;
let task: Record<string, unknown> | null;
const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
const writes: unknown[][] = [];
const storageReads: string[] = [];
const PNG = Buffer.from("89504e470d0a1a0a00000000", "hex");
let imageReply: () => Response;
let utilityReply: () => Response;
let storedImage: (key: string) => { body: Buffer; contentType: string };
let restoreFetch: () => void;

before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: {} } });
  const realStore = await import("../lib/taskStore");
  mock.module("../lib/taskStore", {
    namedExports: { ...realStore, getTaskWithProject: async () => task },
  });
  const realHandler = await import("../lib/taskWrites/handler");
  mock.module("../lib/taskWrites/handler", {
    namedExports: {
      ...realHandler,
      TaskUpdateHandler: {
        run: async (_actor: unknown, fn: (ctx: unknown) => Promise<unknown>) => fn({
          regenerateTask: async (...args: unknown[]) => {
            writes.push(args);
            return { id: "t1", title: args[1], steps: args[2] };
          },
        }),
      },
    },
  });
  mock.module("../lib/agentActivity", {
    namedExports: { resolveActor: () => ({ actorType: "user", actorId: "test" }) },
  });
  mock.module("../lib/llmUrl", {
    namedExports: { resolveLlmUrl: async () => "http://utility.test" },
  });
  mock.module("../lib/storage", {
    namedExports: {
      getStorage: async () => ({
        get: async (key: string) => {
          storageReads.push(key);
          return storedImage(key);
        },
      }),
    },
  });
  // Fail rather than contacting the old hard-coded provider on the RED run.
  mock.module("ai", {
    namedExports: { generateText: async () => { throw new Error("Legacy provider called"); } },
  });
  mock.module("@ai-sdk/anthropic", { namedExports: { anthropic: () => "legacy" } });
  const { Hono } = await import("hono");
  const { taskRoutes } = await import("./tasks");
  app = new Hono<AppEnv>();
  app.route("/", taskRoutes);
});

beforeEach(() => {
  calls.length = 0;
  writes.length = 0;
  storageReads.length = 0;
  task = { id: "t1", title: "Original", description: "Plan the work", imageUrls: [], project: null };
  imageReply = () => new Response(PNG, { headers: { "content-type": "image/png" } });
  storedImage = () => ({ body: PNG, contentType: "image/png" });
  utilityReply = () => Response.json({
    content: '```json\n{"title":"New plan","steps":[{"title":"Check inputs"}]}\n```',
    model: "configured-maintenance-model",
  });
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, ...(init?.body && { body: JSON.parse(String(init.body)) }) });
    return url.endsWith("/v1/llm/complete") ? utilityReply() : imageReply();
  });
  restoreFetch = () => fetchMock.mock.restore();
});

const regenerate = () => app.request("/api/tasks/tasks/t1/regenerate", { method: "POST" });
const utilityCalls = () => calls.filter((call) => call.url.endsWith("/v1/llm/complete"));
// Keep suite-scoped module mocks installed for the lazy storage import.
afterEach(() => restoreFetch());

test("uses configured utility completion without a provider/model override", async () => {
  task!.project = { name: "Example", contextPrompt: "Keep the existing API" };
  const response = await regenerate();
  assert.equal(response.status, 200);
  assert.equal(utilityCalls().length, 1);
  const body = utilityCalls()[0].body!;
  assert.equal(body.model, undefined);
  assert.equal(body.prompt, "Plan the work");
  assert.match(String(body.system), /Keep the existing API/);
  assert.equal(body.caller, "task_regenerate");
  assert.deepEqual(body.image_urls, []);
  assert.deepEqual(writes, [["t1", "New plan", [{ title: "Check inputs", type: "PLAN" }]]]);
});

test("downloads and forwards every attachment in order as inline images", async () => {
  task!.imageUrls = ["/api/uploads/serve/first.png", "https://images.test/second.png"];
  const response = await regenerate();
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(storageReads, ["first.png"]);
  assert.equal(calls[0].url, "https://images.test/second.png");
  assert.deepEqual(utilityCalls()[0].body!.image_urls, [
    `data:image/png;base64,${PNG.toString("base64")}`,
    `data:image/png;base64,${PNG.toString("base64")}`,
  ]);
});

test("first-party absolute uploads use storage without an authenticated HTTP self-fetch", async () => {
  const origin = process.env.AGENT_ORIGIN || "http://localhost:3000";
  task!.imageUrls = [new URL("/api/uploads/serve/originals/first.png", origin).toString()];
  // An HTTP image request would fail under session authentication.
  imageReply = () => new Response("Unauthorized", { status: 401 });
  assert.equal((await regenerate()).status, 200);
  assert.deepEqual(storageReads, ["originals/first.png"]);
  assert.equal(calls.length, 1);
  assert.equal(utilityCalls().length, 1);
});

test("foreign upload URLs remain HTTP downloads, never local storage reads", async () => {
  task!.imageUrls = ["https://foreign.test/api/uploads/serve/first.png"];
  assert.equal((await regenerate()).status, 200);
  assert.deepEqual(storageReads, []);
  assert.equal(calls[0].url, "https://foreign.test/api/uploads/serve/first.png");
});

test("accepted 7 MiB originals use the stored preview without losing an attachment", async () => {
  const shard = `aa/aa/${"a".repeat(64)}`;
  const original = `originals/${shard}.png`;
  const preview = `derived/preview_1024/${shard}.jpg`;
  const jpeg = Buffer.from("ffd8ff", "hex");
  task!.imageUrls = [`/api/uploads/serve/${original}`, "https://images.test/second.png"];
  storedImage = (key) => key === original
    ? { body: Buffer.alloc(7 * 1024 * 1024), contentType: "image/png" }
    : { body: jpeg, contentType: "image/jpeg" };
  assert.equal((await regenerate()).status, 200);
  assert.deepEqual(storageReads, [preview]);
  assert.deepEqual(utilityCalls()[0].body!.image_urls, [
    `data:image/jpeg;base64,${jpeg.toString("base64")}`,
    `data:image/png;base64,${PNG.toString("base64")}`,
  ]);
});

test("five accepted 4.5 MiB originals use previews that fit the aggregate cap", async () => {
  const shards = ["a", "b", "c", "d", "e"].map((c) => `${c.repeat(2)}/${c.repeat(2)}/${c.repeat(64)}`);
  task!.imageUrls = shards.map((shard) => `/api/uploads/serve/originals/${shard}.png`);
  const jpeg = Buffer.from("ffd8ff", "hex");
  storedImage = (key) => key.startsWith("originals/")
    ? { body: Buffer.alloc(4.5 * 1024 * 1024), contentType: "image/png" }
    : { body: jpeg, contentType: "image/jpeg" };
  assert.equal((await regenerate()).status, 200);
  assert.deepEqual(storageReads, shards.map((shard) => `derived/preview_1024/${shard}.jpg`));
  assert.deepEqual(utilityCalls()[0].body!.image_urls, shards.map(() => `data:image/jpeg;base64,${jpeg.toString("base64")}`));
});

test("a missing large-original preview fails visibly without omitting the image", async () => {
  const original = `originals/aa/aa/${"a".repeat(64)}.png`;
  task!.imageUrls = [`/api/uploads/serve/${original}`];
  storedImage = (key) => {
    if (key !== original) throw new Error("Missing preview");
    return { body: Buffer.alloc(7 * 1024 * 1024), contentType: "image/png" };
  };
  const response = await regenerate();
  assert.equal(response.status, 502);
  assert.match((await response.json() as { error: string }).error, /[Ii]mage 1/);
  assert.deepEqual(calls, []);
  assert.deepEqual(writes, []);
});

test("stored previews remain subject to the utility image size cap", async () => {
  task!.imageUrls = [`/api/uploads/serve/originals/aa/aa/${"a".repeat(64)}.png`];
  storedImage = () => ({ body: Buffer.alloc(7 * 1024 * 1024), contentType: "image/png" });
  assert.equal((await regenerate()).status, 400);
  assert.equal(storageReads.length, 1);
  assert.deepEqual(calls, []);
  assert.deepEqual(writes, []);
});

test("a missing local upload names its index and never falls back to HTTP or text only", async () => {
  task!.imageUrls = ["/api/uploads/serve/missing.png"];
  storedImage = () => { throw new Error("Not found"); };
  const response = await regenerate();
  assert.equal(response.status, 502);
  assert.match((await response.json() as { error: string }).error, /[Ii]mage 1/);
  assert.deepEqual(calls, []);
  assert.deepEqual(writes, []);
});

test("a missing task makes no utility call or write", async () => {
  task = null;
  assert.equal((await regenerate()).status, 404);
  assert.deepEqual(calls, []);
  assert.deepEqual(writes, []);
});

test("an invalid local URL fails visibly without silently dropping an image", async () => {
  task!.imageUrls = ["blob:https://example.test/local"];
  const response = await regenerate();
  assert.equal(response.status, 400);
  assert.match((await response.json() as { error: string }).error, /[Ii]mage 1/);
  assert.deepEqual(calls, []);
  assert.deepEqual(writes, []);
});

test("an attachment fetch failure names its index and makes no model call", async () => {
  task!.imageUrls = ["https://images.test/missing.png"];
  imageReply = () => new Response("Not found", { status: 404 });
  const response = await regenerate();
  assert.equal(response.status, 502);
  assert.match((await response.json() as { error: string }).error, /[Ii]mage 1/);
  assert.equal(utilityCalls().length, 0);
  assert.deepEqual(writes, []);
});

test("unsupported attachment types are rejected before a utility call", async () => {
  task!.imageUrls = ["https://images.test/not-an-image"];
  imageReply = () => new Response("<html>wrong content</html>", { headers: { "content-type": "text/html" } });
  assert.equal((await regenerate()).status, 400);
  assert.equal(utilityCalls().length, 0);
  assert.deepEqual(writes, []);
});

test("more than 32 images are rejected before any download or model call", async () => {
  task!.imageUrls = Array.from({ length: 33 }, (_, n) => `https://images.test/${n}.png`);
  assert.equal((await regenerate()).status, 400);
  assert.deepEqual(calls, []);
  assert.deepEqual(writes, []);
});

test("oversized streamed images without content-length are rejected before the model", async () => {
  task!.imageUrls = ["https://images.test/large.png"];
  imageReply = () => new Response(new Uint8Array(5 * 1024 * 1024 + 1), {
    headers: { "content-type": "image/png" },
  });
  assert.equal((await regenerate()).status, 400);
  assert.equal(utilityCalls().length, 0);
  assert.deepEqual(writes, []);
});

test("aggregate image overflow is rejected rather than dropping images", async () => {
  task!.imageUrls = Array.from({ length: 5 }, (_, n) => `https://images.test/${n}.png`);
  imageReply = () => new Response(new Uint8Array(5 * 1024 * 1024), {
    headers: { "content-type": "image/png" },
  });
  assert.equal((await regenerate()).status, 400);
  assert.equal(utilityCalls().length, 0);
  assert.deepEqual(writes, []);
});

test("a vision failure remains actionable with no text-only retry or write", async () => {
  task!.imageUrls = ["https://images.test/one.png"];
  utilityReply = () => Response.json({ detail: "Choose a vision-capable model in settings" }, { status: 422 });
  const response = await regenerate();
  assert.equal(response.status, 422);
  assert.match((await response.json() as { error: string }).error, /vision-capable/);
  assert.equal(utilityCalls().length, 1);
  assert.deepEqual(writes, []);
});

test("unconfigured utility returns 503 without changing the task", async () => {
  utilityReply = () => Response.json({ detail: "No maintenance model configured" }, { status: 503 });
  const response = await regenerate();
  assert.equal(response.status, 503);
  assert.match((await response.json() as { error: string }).error, /No maintenance model/);
  assert.equal(utilityCalls().length, 1);
  assert.deepEqual(writes, []);
});

test("a reply with no usable plan is refused and the steps stay", async () => {
  for (const content of ['{"title":"New plan"}', '{"title":"New plan","steps":[]}', '{"steps":[{"title":"  "},null]}', "null", "Sorry, I can't."]) {
    utilityReply = () => Response.json({ content });
    const response = await regenerate();
    assert.equal(response.status, 502, content);
    assert.match((await response.json() as { error: string }).error, /steps are unchanged/);
  }
  assert.deepEqual(writes, []);
});

test("an unknown step type becomes a plain step, and a missing title keeps the old one", async () => {
  utilityReply = () => Response.json({ content: '{"steps":[{"title":"Look","type":"SEARCH"},{"title":"Do it","type":"THINK"}]}' });
  assert.equal((await regenerate()).status, 200);
  assert.deepEqual(writes, [["t1", "Original", [{ title: "Look", type: "SEARCH" }, { title: "Do it", type: "PLAN" }]]]);
});
