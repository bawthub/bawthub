import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { normalizeMessageAuthor, resolvedAuthorOr } from "@/app/chat/messageAuthor";
import { viewerAuthorQueryKey } from "@/app/chat/useViewerAuthor";
import { toForm } from "@/app/(app)/(dashboard)/tools/bots/_lib/botForm";
import { profilePayload } from "@/app/(app)/(dashboard)/tools/bots/_lib/botPayload";
import { toolsApi, type BotProfileDetail } from "./api";
import { readProfile, saveProfileFields } from "./profileEditorApi";

const botPath = "/api/chat/proxy/v1/bots/fixture-bot/profile";
const botContextPath = "/api/chat/proxy/v1/profiles/bot/fixture-bot";
const userPath = "/api/chat/proxy/v1/profiles/user/fixture-user";

// Disposable endpoint storage, no proxy or real bot/user. A fresh GET after
// both saves reloads exactly what the endpoint persisted, not client state.
test("shared Profile writes once per edit, and stale bot config saves preserve it across reload", async (t) => {
  let bot: BotProfileDetail = {
    slug: "fixture-bot", name: "Old name", description: "Old description", color: "rose",
    avatar: "B", avatar_render: "old-render", endpoint_id: 12, harness: "chat", system_prompt: "Old prompt", tags: [],
  };
  const legacyBot = {
    entity_type: "bot", entity_id: "fixture-bot", display_name: "Legacy name", description: "Legacy description",
    avatar: "L", avatar_render: "legacy-render", color: "amber", summary: "Keep this summary",
    attributes: [{ id: 33, category: "fact", key: "fixture", value: true }],
  };
  let user = { entity_type: "user", entity_id: "fixture-user", display_name: "Old user", color: "cyan" };
  const writes: Array<{ url: string; payload: object }> = [];
  const fixtureWindow = new EventTarget();
  const dispatchEvent = t.mock.method(fixtureWindow, "dispatchEvent");
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: fixtureWindow, configurable: true });
  t.after(() => originalWindow
    ? Object.defineProperty(globalThis, "window", originalWindow)
    : Reflect.deleteProperty(globalThis, "window"));
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      const payload = JSON.parse(String(init.body));
      writes.push({ url: input, payload });
      if (input === botPath) {
        bot = { ...bot, ...payload, ...(Object.hasOwn(payload, "avatar") ? { avatar_render: null } : {}) };
        return Response.json(bot);
      }
      if (input === userPath) {
        user = { ...user, ...payload };
        return Response.json(user);
      }
      throw new Error(`Unexpected mutation to ${input}`);
    }
    if (input === botPath) return Response.json(bot);
    if (input === botContextPath) return Response.json(legacyBot);
    if (input === userPath) return Response.json(user);
    throw new Error(`Unstubbed ${input}`);
  });

  const client = new QueryClient();
  t.after(() => client.clear());
  const stale = await toolsApi.getBotProfile("fixture-bot");
  const baseline = toForm(stale);
  const target = { type: "bot", id: "fixture-bot" } as const;
  await saveProfileFields(target, { display_name: " New bot ", description: "", avatar: "" }, client);
  await saveProfileFields(target, { color: "#123456" }, client);
  assert.deepEqual(writes, [
    { url: botPath, payload: { name: "New bot", description: "", avatar: null } },
    { url: botPath, payload: { color: "#123456" } },
  ]);
  assert.equal(dispatchEvent.mock.callCount(), 2);
  await toolsApi.patchBotProfile(target.id, profilePayload({ ...baseline, system_prompt: "New prompt" }, stale, baseline, "fixture-user"));

  const reloaded = await readProfile(target);
  assert.equal(reloaded.display_name, "New bot");
  assert.equal(reloaded.description, "");
  assert.equal(reloaded.avatar, null);
  assert.equal(reloaded.avatar_render, null);
  assert.equal(reloaded.color, "#123456");
  assert.equal(reloaded.summary, legacyBot.summary);
  assert.deepEqual(reloaded.attributes, legacyBot.attributes);
  assert.equal((await toolsApi.getBotProfile(target.id)).system_prompt, "New prompt");

  const person = { type: "user", id: "fixture-user" } as const;
  await saveProfileFields(person, { display_name: "New user" }, client);
  assert.deepEqual(writes.at(-1), { url: userPath, payload: { display_name: "New user" } });
  assert.equal((await readProfile(person)).display_name, "New user");
});

test("Users self-color save wins over an in-flight viewer lookup for the next chat turn", async (t) => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const me = { type: "user", id: "fixture-user" } as const;
  const before = { entity_type: "user", entity_id: me.id, display_name: "Fixture User", color: "cyan" };
  const saved = { ...before, color: "#abcdef" };
  const writes: Array<{ url: string; body: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    assert.equal(init?.method, "PATCH");
    writes.push({ url, body: JSON.parse(String(init?.body)) });
    return Response.json(saved);
  });

  const key = viewerAuthorQueryKey(me.id);
  client.setQueryData(key, before);
  let releaseStale!: (row: typeof before) => void;
  const staleResponse = new Promise<typeof before>((resolve) => { releaseStale = resolve; });
  let aborted = false;
  const stale = client.fetchQuery({ queryKey: key, queryFn: ({ signal }) => {
    signal.addEventListener("abort", () => { aborted = true; });
    return staleResponse;
  } });
  assert.equal(client.getQueryState(key)?.fetchStatus, "fetching");

  await saveProfileFields(me, { color: "#ABCDEF" }, client);
  assert.equal(aborted, true);
  releaseStale(before);
  await Promise.all([stale, staleResponse]);
  assert.deepEqual(writes, [{ url: userPath, body: { color: "#ABCDEF" } }]);
  assert.deepEqual(client.getQueryData(key), saved);
  const chatAuthor = resolvedAuthorOr("user", me.id, normalizeMessageAuthor(client.getQueryData(key)));
  assert.equal(chatAuthor.color, saved.color);
});
