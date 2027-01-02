import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { outsideAiRoutes } from "./outside-ai";

test("an older llm-bawt without the list reads as no list, not as an outage (TASK-4766)", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const app = new Hono<AppEnv>().route("/", outsideAiRoutes);
  const status = async (reply: () => Response) => {
    globalThis.fetch = (async () => reply()) as typeof fetch;
    return (await app.request("/api/outside-ai")).status;
  };
  assert.equal(await status(() => Response.json({ detail: "Not Found" }, { status: 404 })), 404);
  assert.equal(await status(() => Response.json({ detail: "down" }, { status: 500 })), 503);
  assert.equal(await status(() => Response.json({ companies: [] })), 200);
});
