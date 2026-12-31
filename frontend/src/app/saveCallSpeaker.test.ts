import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { saveCallSpeaker } from "./saveCallSpeaker";

let stored: Record<string, unknown>;
let writes: string[];
let refuse = false;
let narratorModel: string | null;
let client: QueryClient;

beforeEach(() => {
  [stored, writes, refuse, narratorModel] = [{}, [], false, "small@key"];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input, "https://example.test");
    if (url.pathname.endsWith("/live-voice/options")) return Response.json({ model: "live-1" });
    if (url.pathname.endsWith("/narrator-model")) return Response.json({ model: narratorModel });
    if (init?.method === "PUT" || init?.method === "DELETE") {
      if (refuse) return Response.json({ detail: "Admins only" }, { status: 403 });
      const body = init.method === "PUT" ? JSON.parse(String(init.body)) : Object.fromEntries(url.searchParams);
      assert.deepEqual([body.scope_type, body.scope_id], ["bot", "sample"]);
      if (init.method === "PUT") stored[body.key] = body.value;
      else delete stored[body.key];
      writes.push(`${init.method} ${body.key}`);
      return Response.json({});
    }
    return Response.json({ settings: Object.entries(stored).map(([key, value]) => ({ key, value })) });
  });
});
afterEach(() => { mock.restoreAll(); client.clear(); });

test("who speaks is kept for the bot's next calls, whichever way it changes", async () => {
  stored = { live_voice_model: "live-chosen", narrates_calls: true };
  assert.equal(await saveCallSpeaker(client, "sample", "bot"), true);
  assert.deepEqual(stored, {});
  assert.equal(await saveCallSpeaker(client, "sample", "openai"), true);
  assert.deepEqual(stored, { live_voice_model: "live-1" });
  assert.equal(await saveCallSpeaker(client, "sample", "narrator"), true);
  assert.deepEqual(stored, { narrates_calls: true });
  writes = [];
  assert.equal(await saveCallSpeaker(client, "sample", "narrator"), true);
  assert.deepEqual(writes, [], "already so");
  stored = { live_voice_model: "live-chosen" };
  await saveCallSpeaker(client, "sample", "openai");
  assert.deepEqual(stored, { live_voice_model: "live-chosen" }, "a model picked before stays");
});

test("it says so when the choice can't be kept", async () => {
  stored = { live_voice_model: "live-1" };
  refuse = true;
  assert.equal(await saveCallSpeaker(client, "sample", "bot"), false);
  stored = {};
  assert.equal(await saveCallSpeaker(client, "sample", "bot"), false, "someone who isn't an admin reads no settings");
  stored = { live_voice_model: "live-1" };
  refuse = false;
  narratorModel = null;
  assert.equal(await saveCallSpeaker(client, "sample", "narrator"), false, "Narrator has no model to use");
  assert.deepEqual(stored, { live_voice_model: "live-1" });
});
