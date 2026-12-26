import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { toolsApi } from "./api";
import type { RuntimeSettingsResponse, SettingsResponse } from "@/lib/api-types";
import {
  ALL_SETTINGS_KEY, clearRuntimeSetting, fetchRuntimeSettings, GLOBAL_SETTINGS, runtimeSetting, runtimeSettingsKey,
  runtimeSettingsQuery, saveRuntimeSetting, type SettingsScope,
} from "./runtimeSettings";

const BOT: SettingsScope = { type: "bot", slug: "sample" };
const scoped = (settings: { key: string; value: unknown }[]) => ({ settings }) as RuntimeSettingsResponse;
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
const botValue = (client: QueryClient, key: string) =>
  runtimeSetting(client.getQueryData<RuntimeSettingsResponse>(runtimeSettingsKey(BOT)), key);
const allRows = (client: QueryClient) => client.getQueryData<SettingsResponse>(ALL_SETTINGS_KEY)!.settings
  .map((r) => `${r.scope_type}:${r.scope_id}:${r.key}=${String(r.value)}`).sort();

function loadedClient() {
  const client = newClient();
  client.setQueryData(runtimeSettingsKey(BOT), scoped([{ key: "a", value: 1 }]));
  client.setQueryData(runtimeSettingsKey(GLOBAL_SETTINGS), scoped([{ key: "a", value: 9 }]));
  client.setQueryData(ALL_SETTINGS_KEY, {
    settings: [
      { scope_type: "global", scope_id: "*", key: "a", value: 9 },
      { scope_type: "bot", scope_id: "sample", key: "a", value: 1 },
    ],
  });
  return client;
}

test("saving and clearing a bot's setting updates every loaded copy and no other scope", async (t) => {
  t.mock.method(toolsApi, "setRuntimeSetting", async () => ({}));
  t.mock.method(toolsApi, "deleteRuntimeSetting", async () => ({}));
  const client = loadedClient();
  await saveRuntimeSetting(client, BOT, "a", 2);
  assert.equal(botValue(client, "a"), 2);
  assert.deepEqual(allRows(client), ["bot:sample:a=2", "global:*:a=9"]);
  await clearRuntimeSetting(client, BOT, "a");
  assert.equal(botValue(client, "a"), undefined);
  assert.deepEqual(allRows(client), ["global:*:a=9"]);
  assert.equal(runtimeSetting(client.getQueryData(runtimeSettingsKey(GLOBAL_SETTINGS)), "a"), 9);
});

test("a refused save changes nothing on screen", async (t) => {
  t.mock.method(toolsApi, "setRuntimeSetting", async () => { throw new Error("refused"); });
  const client = loadedClient();
  await assert.rejects(saveRuntimeSetting(client, BOT, "a", 2), /refused/);
  assert.equal(botValue(client, "a"), 1);
});

test("saving before a scope has loaded does not invent a half-filled copy", async (t) => {
  t.mock.method(toolsApi, "setRuntimeSetting", async () => ({}));
  const client = newClient();
  await saveRuntimeSetting(client, BOT, "a", 2);
  assert.equal(client.getQueryData(runtimeSettingsKey(BOT)), undefined);
  assert.equal(client.getQueryData(ALL_SETTINGS_KEY), undefined);
});

test("a read that started before the save can't put the old value back", { timeout: 5000 }, async (t) => {
  let stored = 1;
  const release: Array<() => void> = [];
  t.mock.method(toolsApi, "setRuntimeSetting", async () => { stored = 2; return {}; });
  t.mock.method(toolsApi, "getRuntimeSettings", async () => {
    const answer = scoped([{ key: "a", value: stored }]);
    await new Promise<void>((resolve) => release.push(resolve));
    return answer;
  });
  const client = loadedClient();
  // A mounted screen, so the restarted read has someone to answer.
  const { QueryObserver } = await import("@tanstack/react-query");
  const stop = new QueryObserver(client, { ...runtimeSettingsQuery(BOT), staleTime: Infinity }).subscribe(() => {});
  const oldRead = fetchRuntimeSettings(client, BOT).catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await saveRuntimeSetting(client, BOT, "a", 2);
  await new Promise((resolve) => setTimeout(resolve, 0));
  release.forEach((finish) => finish());
  await oldRead;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(release.length, 2, "the read starts again after the save");
  assert.equal(botValue(client, "a"), 2);
  stop();
});
