/** TASK-4515: a bot on a call reads and changes settings by voice, and hears what the device really holds. */
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { emitAppEvent } from "@/lib/appEvents";
import { PreferencesContext } from "@/lib/preferences";
import { chimesEnabled, setChimesEnabled } from "../nativeShell/earcons";
import type { Speaker } from "@/lib/wire/voice";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { answerCallSetting, CALL_SETTINGS, type CallSettingContext, type EarlierValues } from "./callSettingList";
import CallSettingRequests from "./CallSettingRequests";
import { noteSentHere } from "./voice/speakerClaims";

const store = () => useVoiceCallControls.getState();
const VOICES = [
  { id: "a1", name: "Amber · azure", provider: "azure", locale: "en-US", speed: true },
  { id: "a2", name: "Brook · azure", provider: "azure", locale: "en-US", speed: true },
  { id: "a3", name: "Celine · azure", provider: "azure", locale: "fr-FR", speed: true },
  { id: "m1", name: "Amber Light · moshi", provider: "moshi", speed: true, moshiPath: "light.wav" },
];

let call: VoiceCallControls;
let saved: { volume: number; tone: boolean; effort: string };
let starred: string[];
let taken: string[];
let earlier: EarlierValues;
const ctx: CallSettingContext = {
  call: () => call,
  saveVolume: (volume) => { saved.volume = volume; },
  workingTone: () => saved.tone,
  saveWorkingTone: (on) => { saved.tone = on; },
  isStarred: (key) => starred.includes(key),
  ownSpeed: async (path) => (path ? 1.15 : 1),
  takenVoices: () => new Set(taken),
  effort: async () => ({
    level: saved.effort,
    options: [{ value: "", label: "Default" }, { value: "low", label: "Low" }, { value: "high", label: "High" }],
    save: async (level) => { saved.effort = level; },
  }),
};
const ask = async (setting?: string, value?: string) => await answerCallSetting({ setting, value }, ctx, earlier, 20) as Record<string, unknown>;

beforeEach(() => {
  localStorage.clear();
  saved = { volume: 1, tone: true, effort: "" };
  starred = [];
  taken = [];
  earlier = new Map();
  call = { inCall: true, callBot: "ada", botLabel: "Ada", voices: VOICES, voiceId: "a1", setVoice: (id: string | null) => { call = { ...call, voiceId: id }; }, speed: null, setSpeed: (speed: number | null) => { call = { ...call, speed }; } } as unknown as VoiceCallControls;
  store().setVolume(1);
  store().setReviewSeconds(3);
  store().setSendOnKeyword(false);
  setChimesEnabled(true);
});

test("louder, a value and put it back, each read back from the live call", async () => {
  assert.deepEqual(await ask("volume", "up").then((r) => [r.value, r.was, r.changed]), ["120%", "100%", true]);
  assert.equal(store().volume, 1.2);
  assert.equal(saved.volume, 1.2, "kept on the account too");
  assert.equal((await ask("Volume", "back")).value, "100%");
  assert.equal((await ask("volume", "70 percent")).value, "70%");
  store().setVolume(1.5);
  assert.deepEqual(await ask("volume", "up").then((r) => [r.changed, r.note]), [false, "That is as far as it goes."]);
  for (const bad of ["0", "900", "loud"]) assert.match(String((await ask("volume", bad)).error), /from 25 to 150/);
  assert.equal(store().volume, 1.5);
});

test("a voice by name, another one, and back", async () => {
  assert.equal((await ask("voice", "celine")).value, "Celine · azure");
  assert.equal((await ask("voice", "back")).value, "Amber · azure");
  assert.equal((await ask("voice", "next")).value, "Brook · azure");
  assert.equal((await ask("voice", "next")).value, "Amber · azure", "stays with the same kind of voice");
  starred = ["azure:a3", "moshi:m1"];
  assert.equal((await ask("voice", "next")).value, "Celine · azure", "starred ones first");
  assert.match(String((await ask("voice", "azure")).error), /fits several: Amber · azure, Brook · azure/);
  assert.match(String((await ask("voice", "Zelda")).error), /no “Zelda”.*Brook · azure/);
  assert.equal(call.voiceId, "a3");
});

test("another voice is one no other bot uses, or a shared one when all are taken", async () => {
  taken = ["a2"];
  assert.equal((await ask("voice", "next")).value, "Celine · azure", "past the taken one, though it is most like this voice");
  assert.equal((await ask("voice", "brook")).value, "Brook · azure", "a named voice is given, taken or not");
  call = { ...call, voiceId: "a1", voices: [VOICES[0], { ...VOICES[3], id: "m2", name: "Copy · moshi" }, VOICES[3], VOICES[2]] };
  taken = ["m1"];
  assert.equal((await ask("voice", "next")).value, "Celine · azure", "nor one on the same recording as a taken one");
  call = { ...call, voiceId: "a1", voices: VOICES };
  taken = ["a2", "a3", "m1"];
  assert.equal((await ask("voice", "next")).value, "Brook · azure");
  starred = ["azure:a2", "moshi:m1"];
  taken = ["a2"];
  assert.equal((await ask("voice", "next")).value, "Amber Light · moshi", "a free starred one before the rest");
});

test("who speaks: Narrator, the bot itself, and why it can't be", async () => {
  useVoiceCallControls.setState({ speaker: "bot" });
  let refusal = "";
  let kept = true;
  call = { ...call, setSpeaker: async (speaker: Speaker) => {
    if (refusal) throw new Error(refusal);
    useVoiceCallControls.setState({ speaker });
    return kept;
  } };
  assert.deepEqual(await ask("voice_mode", "narrator").then((r) => [r.value, r.was, r.changed]), ["Narrator", "Ada's own voice", true]);
  assert.deepEqual(await ask("voice_mode", "openai narrator").then((r) => [r.value, r.was]), ["OpenAI Narrator", "Narrator"]);
  await ask("voice_mode", "narrator");
  for (const own of ["own", "your own voice", "normal"]) {
    assert.equal((await ask("voice_mode", own)).value, "Ada's own voice", own);
    assert.equal((await ask("narrator", "openai")).value, "OpenAI Narrator");
  }
  refusal = "OpenAI Narrator can't start right now.";
  useVoiceCallControls.setState({ speaker: "bot" });
  assert.match(String((await ask("voice_mode", "openai")).error), /wasn't changed: OpenAI Narrator can't start/);
  assert.equal(store().speaker, "bot");

  refusal = "";
  assert.match(String((await ask("voice_mode", "openai")).note), /once this reply is over.*Saved/);
  kept = false;
  assert.match(String((await ask("voice_mode", "own")).note), /Narrator is off for this call.*this call only/);
});

test("who speaks isn't reported as changed while the old voice goes on (TASK-4918)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  useVoiceCallControls.setState({ speaker: "openai" });
  call = { ...call, setSpeaker: () => new Promise<boolean>(() => {}) };
  const answer = ask("voice_mode", "own");
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(8_000);
  assert.equal((await answer).error, "I asked to switch voices, but I can't confirm the change yet.");
});

test("a switch that happened isn't denied while saving it is slow (TASK-4918)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  useVoiceCallControls.setState({ speaker: "openai" });
  call = { ...call, setSpeaker: (speaker: Speaker) => {
    useVoiceCallControls.setState({ speaker });
    return new Promise<boolean>(() => {});
  } };
  const answer = ask("voice_mode", "own");
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(8_000);
  const { changed, value, note } = await answer;
  assert.deepEqual([changed, value], [true, "Ada's own voice"]);
  assert.equal(note, "Narrator is off for this call. I can't confirm yet whether that's saved for later calls.");
});

test("speed is this bot's own, and starts from its voice's", async () => {
  assert.equal((await ask("speech_speed")).value, "Default (1×)");
  assert.equal((await ask("speed", "down")).value, "0.9×");
  assert.equal(call.speed, 0.9);
  assert.equal((await ask("speech_speed", "1.3x")).value, "1.3×");
  assert.match(String((await ask("speech_speed", "7")).error), /0.8×, 0.9×, Normal/);
  assert.equal((await ask("speech_speed", "back")).value, "0.9×");
  assert.equal((await ask("speech_speed", "default")).value, "Default (1×)");
  assert.equal(call.speed, null);
  call = { ...call, speed: 1.3 } as VoiceCallControls;
  await ask("speech_speed", "back to default");
  assert.equal(call.speed, null);
  await ask("voice", "Amber Light");
  assert.equal((await ask("speech_speed")).value, "Default (1.15×)");
  assert.equal((await ask("speech_speed", "up")).value, "1.2×", "a step from the voice's own");
  assert.equal((await ask("speech_speed", "normal")).value, "Normal");
  assert.equal(call.speed, 1);
  call = { ...call, voices: [{ id: "p1", name: "Plain · pocket" }], voiceId: "p1" };
  assert.match(String((await ask("speech_speed", "up")).error), /no speed setting/);
});

test("chimes, review and effort", async () => {
  assert.equal((await ask("chime", "off")).value, "Off");
  assert.equal(saved.tone, false);
  assert.equal((await ask("call_sounds", "off")).value, "Off");
  assert.equal(chimesEnabled(), false);
  assert.match(String((await ask("working_tone", "on")).note), /Silent anyway while call_sounds is off/);
  assert.equal((await ask("review_seconds", "5")).value, "5 seconds");
  assert.equal(store().reviewSeconds, 5);
  assert.match(String((await ask("effort", "up")).error), /can't go up from Default. It takes: Default, Low, High/);
  assert.equal((await ask("effort", "high")).value, "High");
});

test("everything is listed, and what can't be done here says why", async () => {
  const { settings } = await ask() as unknown as { settings: { setting: string; value?: string; unavailable?: string }[] };
  assert.deepEqual(settings.map((s) => s.setting), CALL_SETTINGS.map((s) => s.name));
  assert.ok(settings.every((s) => (s.value === undefined) !== (s.unavailable === undefined)));
  assert.match(String((await ask("brightness", "up")).error), /no setting called “brightness”.*volume/);
});

test("a change the device doesn't take is never reported as done", async () => {
  call = { ...call, setVoice: () => {} };
  assert.match(String((await ask("voice", "Brook")).error), /didn't take it: Voice is still Amber · azure/);
  call = { ...call, setVoice: () => { throw new Error("offline"); } };
  assert.match(String((await ask("voice", "Brook")).error), /wasn't changed: offline/);
});

type Post = { bot_id: string; claimed?: boolean; answer?: Record<string, unknown> };

/** The mounted component, with a server that answers claims with `accept`. */
async function mounted(accept: boolean, run: (posts: Post[], send: (event: object) => Promise<void>) => Promise<void>) {
  const posts: Post[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes("/v1/ui/call-setting/")) return Response.json({ data: [] });
    posts.push(JSON.parse(String(init?.body)) as Post);
    return Response.json({}, { status: accept ? 200 : 404 });
  }) as typeof fetch;
  const prefs = {
    get: <T,>(_key: string, fallback: T) => fallback, set() {}, remove() {}, setEntry() {}, owner: "sample", loadError: false,
    initialize: async (_key: string, value: unknown) => value, loading: false,
  };
  const client = new QueryClient();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <PreferencesContext.Provider value={prefs}><CallSettingRequests /></PreferencesContext.Provider>
    </QueryClientProvider>,
  ));
  let n = 0;
  const send = (event: object) => act(async () => {
    emitAppEvent("action" in event ? "app:call-action" : "app:call-setting", { request_id: `r${++n}`, bot_id: "ada", ts: Date.now() / 1000, expires_in: 30, ...event });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  try {
    await run(posts, send);
  } finally {
    await act(async () => root.unmount());
    client.clear(); // its timers keep the test process alive for minutes
    globalThis.fetch = realFetch;
    useVoiceCallControls.setState({ localControls: null });
  }
}

test("the window on the call claims, applies and answers; a repeat or a stale one does nothing", async () => {
  await mounted(true, async (posts, send) => {
    useVoiceCallControls.setState({ localControls: call });
    await send({ request_id: "same", setting: "volume", value: "up" });
    await send({ request_id: "same", setting: "volume", value: "up" });
    await send({ setting: "volume", value: "up", ts: Date.now() / 1000 - 90 });
    assert.deepEqual(posts.map((p) => p.claimed ?? p.answer?.value), [true, "120%"]);
    assert.equal(store().volume, 1.2);
  });
});

test("a window without this bot's call, or whose claim is refused, changes nothing", async () => {
  await mounted(true, async (posts, send) => {
    await send({ setting: "volume", value: "up" });
    useVoiceCallControls.setState({ localControls: { ...call, callBot: "max" } });
    await send({ setting: "volume", value: "up" });
    assert.deepEqual(posts, []);
  });
  await mounted(false, async (posts, send) => {
    useVoiceCallControls.setState({ localControls: call });
    await send({ setting: "volume", value: "up" });
    assert.deepEqual(posts.map((p) => p.claimed), [true]);
  });
  assert.equal(store().volume, 1);
});

test("TASK-4660: an action runs only when the user asked in this turn, or in a private conversation, which keeps no messages", async () => {
  await mounted(true, async (posts, send) => {
    useVoiceCallControls.setState({ localControls: call, callThread: null });
    const said = () => String(posts.at(-1)?.answer?.done ?? posts.at(-1)?.answer?.error);
    await send({ action: "stop_playback", user_wrote: false });
    assert.match(said(), /did not ask/);
    await send({ action: "stop_playback", user_wrote: true });
    assert.match(said(), /was stopped/);
    useVoiceCallControls.setState({ callThread: "private-1" });
    await send({ action: "stop_playback", user_wrote: false });
    assert.match(said(), /was stopped/);
    assert.deepEqual(posts.map((p) => p.claimed ?? "answer"), [true, "answer", true, "answer", true, "answer"]);
    useVoiceCallControls.setState({ callThread: null });
  });
});

test("TASK-4913: an action asked for in a typed chat runs in the window that sent the message, call or not", async () => {
  await mounted(true, async (posts, send) => {
    noteSentHere("typed-here");
    const ask = (message_id: string, user_wrote = true) => send({ action: "unpin_chat", user_wrote, message_id });
    await ask("typed-elsewhere");
    assert.equal(posts.length, 0);
    await ask("typed-here");
    await ask("typed-here", false); // private: its messages are never saved
    assert.deepEqual(posts.map((p) => p.claimed ?? p.answer?.error), [true, "No chat is pinned.", true, "No chat is pinned."]);
    useVoiceCallControls.setState({ localControls: call });
    await ask("typed-elsewhere");
    assert.equal(posts.length, 4, "the call's window leaves it to the one they wrote from");
  });
});
