// TASK-1476: the Unraid API location and key come from the llm-bawt
// integration/unraid connection; legacy env applies only when none exists.
import assert from "node:assert/strict";
import test from "node:test";
import { ConnectionUnavailable, type ConnectionClient } from "./connections";
import { DEFAULT_UNRAID_URL, resolveUnraidConfig } from "./unraidConfig";

const client = (result: Awaited<ReturnType<ConnectionClient["get"]>> | Error): ConnectionClient => ({
  get: async () => {
    if (result instanceof Error) throw result;
    return result;
  },
});

test("uses the connection's url and api_key", async () => {
  const cfg = await resolveUnraidConfig({
    client: client({ meta: { url: "http://nas.example" }, secret: { api_key: "k" } }),
    env: { UNRAID_URL: "http://env", UNRAID_API_KEY: "env-key" },
  });
  assert.deepEqual(cfg, { url: "http://nas.example", apiKey: "k" });
});

test("a connection missing api_key is malformed, not an env fallback", async () => {
  await assert.rejects(
    () =>
      resolveUnraidConfig({
        client: client({ meta: { url: "http://nas.example" }, secret: {} }),
        env: { UNRAID_API_KEY: "env-key" },
      }),
    /integration\/unraid unavailable: malformed/,
  );
});

test("not configured falls back to env, then to the generic default", async () => {
  assert.deepEqual(
    await resolveUnraidConfig({ client: client(null), env: { UNRAID_URL: "http://env", UNRAID_API_KEY: "env-key" } }),
    { url: "http://env", apiKey: "env-key" },
  );
  assert.deepEqual(await resolveUnraidConfig({ client: client(null), env: {} }), {
    url: DEFAULT_UNRAID_URL,
    apiKey: null,
  });
});

test("an unusable connection throws even when env is set", async () => {
  await assert.rejects(
    () =>
      resolveUnraidConfig({
        client: client(new ConnectionUnavailable("integration/unraid", "not_connected")),
        env: { UNRAID_URL: "http://env", UNRAID_API_KEY: "env-key" },
      }),
    ConnectionUnavailable,
  );
});
