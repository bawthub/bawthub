import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { createFirstBot, createOrResumeFirstBot } from "./api";
import { COMPANION_LOOKS, COMPANION_STORAGE_KEY, companionInput, readCompanion } from "./companion";
import { CompanionStep } from "./CompanionStep";
import { PurposePicker, readPurpose, TEAM_PURPOSE_STORAGE_KEY } from "./TeamPanel";

const stored = (values: Record<string, string>) => ({ getItem: (key: string) => values[key] ?? null });
const draft = { name: "Mo", look: COMPANION_LOOKS[1].path, about: " Curious and kind. " };
const input = { ...companionInput(draft, "mo", 7), voiceEnabled: false };

test("a companion is sent as what the person chose, and the server writes the prompt", async () => {
  let sent: Record<string, unknown> = {};
  await createFirstBot(input, (async (_url: string, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return Response.json({ ok: true, bot: {}, preferences: {} });
  }) as typeof fetch);
  assert.deepEqual([sent.slug, sent.name, sent.endpoint_id, sent.companion, sent.avatar],
    ["mo", "Mo", 7, { about: "Curious and kind." }, "/model-photos/BawtHubMan.jpg"]);
  assert.ok(!("system_prompt" in sent));
  assert.equal((sent.first_job as { topic: unknown }).topic, null, "without a first job there would be no hello");
});

test("trying again reaches the companion that was saved, whatever route the server gave it", async () => {
  const saved = { endpoint_id: 9, name: "Mo", description: "", avatar: input.avatar, system_prompt: "You are Mo.\nCurious and kind.\nBe that." };
  const retry = (profile: object) => createOrResumeFirstBot(input, "mo", (async (url: string) =>
    url.endsWith("/first-bot") ? Response.json({ detail: "Bot 'mo' already exists" }, { status: 409 })
      : Response.json(url.endsWith("/profile") ? profile : {})) as typeof fetch);
  assert.deepEqual(await retry(saved), { resumed: true });
  await assert.rejects(() => retry({ ...saved, system_prompt: "Someone else." }), /different settings/);
});

test("a reload keeps the choices, and anything unreadable falls back to the start", () => {
  const start = readCompanion(stored({}));
  assert.equal(start.name, "Luna");
  assert.deepEqual(readCompanion(stored({ [COMPANION_STORAGE_KEY]: JSON.stringify({ ...draft, name: "" }) })), { ...draft, name: "" });
  for (const bad of ["{", "3", JSON.stringify({ name: 1, look: "/models/gone.vrm", about: null })]) {
    assert.deepEqual(readCompanion(stored({ [COMPANION_STORAGE_KEY]: bad })), start, bad);
  }
});

test("only a new install offers someone to talk to, first in the list", () => {
  const picker = (companion: boolean) => renderToStaticMarkup(
    <PurposePicker value="solo" onChange={() => {}} coordinator={{ name: "Ada" }} companion={companion} />);
  assert.match(picker(true), /Someone to talk to.*Just Ada/s);
  assert.doesNotMatch(picker(false), /Someone to talk to/);
  assert.equal(readPurpose(stored({ [TEAM_PURPOSE_STORAGE_KEY]: "companion" })), "companion");
});

test("the step shows the chosen look, and says what is remembered once there is a name", () => {
  const step = (name: string) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>
    <CompanionStep draft={{ ...draft, name }} onChange={() => {}} disabled={false} error={null} /></QueryClientProvider>);
  assert.match(step("Mo"), /aria-label="Man in blue"[^>]*aria-pressed="true"/);
  assert.equal(step("Mo").match(/aria-pressed="true"/g)?.length, 1);
  assert.match(step("Mo"), /Mo has memory on/);
  assert.doesNotMatch(step(" "), /memory on/);
});
