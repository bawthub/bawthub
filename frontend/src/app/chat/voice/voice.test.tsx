import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import { botVoice, chatVoiceId } from "./botVoice";
import { isVoicePlaying, stopVoice } from "./voicePlaybackStore";
import { NoVoiceNotice } from "./ChatVoiceSection";
import ChatVoiceRow, { voiceRowLabel } from "./ChatVoiceRow";
import { speakToggleResult } from "./useSpeakToggle";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { VoiceStopControl } from "./VoiceStopButton";
import VoicePickerPanel, { filterPickerVoices, voiceGender, groupVoicesByProvider, overrideResetLabel } from "./VoicePickerPanel";
import type { VoiceManagement } from "./useRenameVoice";
import { startAdd, type AddMode } from "./AddVoiceRow";
import { pocketUploadError } from "./PocketUploadCard";

test("Add tap engages the row (stops Scan) before Pocket consent or adding", () => {
  const run = (isClone: boolean, consenting: boolean) => {
    const calls: string[] = [];
    startAdd("use", {
      isClone, consenting,
      engage: () => calls.push("engage"),
      openConsent: () => calls.push("consent"),
      add: (mode: AddMode) => calls.push(`add:${mode}`),
    });
    return calls;
  };
  // Codex r1 Blocker: the first Pocket tap only opened consent and Scan kept going.
  assert.deepEqual(run(true, false), ["engage", "consent"]);
  assert.deepEqual(run(true, true), ["engage", "add:use"]);
  assert.deepEqual(run(false, false), ["engage", "add:use"]);
});

const bot = (fields: object) => ({ slug: "b", name: "B", ...fields });

test("personal Pocket upload enforces WAV, nonempty and 10 MiB before preview", () => {
  assert.ok(pocketUploadError(null));
  assert.ok(pocketUploadError(new File([], "clip.wav")));
  assert.ok(pocketUploadError(new File(["x"], "clip.mp3")));
  assert.ok(pocketUploadError(new File([new Uint8Array(10 * 1024 * 1024 + 1)], "clip.wav")));
  assert.equal(pocketUploadError(new File(["RIFF"], "clip.WAV")), null);
});

test("effective voice order: override, then bot, then global, else none", () => {
  const own = botVoice(bot({ default_voice: "own", effective_voice: "own", effective_voice_source: "bot" }));
  assert.deepEqual(own, { voice: "own", source: "bot" });
  assert.equal(chatVoiceId("pick", own.voice), "pick");
  assert.equal(chatVoiceId(null, own.voice), "own");

  const global = botVoice(bot({ default_voice: null, effective_voice: "g", effective_voice_source: "global" }));
  assert.deepEqual(global, { voice: "g", source: "global" });
  assert.equal(chatVoiceId(null, global.voice), "g");

  const none = botVoice(bot({ default_voice: null, effective_voice: null, effective_voice_source: null }));
  assert.deepEqual(none, { voice: null, source: null });
  assert.equal(chatVoiceId(null, none.voice), null);
  // An override alone is a voice: the menu shows controls, not the no-voice notice.
  assert.equal(chatVoiceId("pick", none.voice), "pick");
});

test("loading bot or preferences cannot temporarily select a false voice", () => {
  // On a cold menu open, the bot default may arrive before the saved override.
  // Neither the visible row nor the streaming voice may use it in that gap.
  assert.equal(chatVoiceId(null, "bot-default", true), null);
  assert.equal(chatVoiceId("saved-pick", null, true), null);
  assert.equal(voiceRowLabel(null, [], true), "Loading voice…");
  assert.equal(chatVoiceId("saved-pick", "bot-default", false), "saved-pick");
  assert.equal(voiceRowLabel("saved-pick", [{ id: "saved-pick", name: "Chosen voice" }], false), "Chosen voice");
});

test("a cold voice menu renders neutral state until the bot and preferences hydrate", () => {
  const client = new QueryClient();
  client.setQueryData(BOTS_QUERY_KEY, [{ slug: "test-bot", name: "Test", effective_voice: "wrong-default" }]);
  try {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <VoiceCallProvider><ChatVoiceRow selectedBot="test-bot" onOpen={() => {}} /></VoiceCallProvider>
      </QueryClientProvider>,
    );
    assert.match(html, /Loading voice…/);
    assert.doesNotMatch(html, /wrong-default|No voice set|Set a default in TTS settings/);
    // TASK-2428: the on/off switch sits on the row, inert until the voice resolves.
    assert.match(html, /role="switch" aria-checked="false" aria-label="Speak responses"[^>]*disabled/);
  } finally {
    client.clear();
  }
});

test("a bot with no own voice still gets one when the global default is set", () => {
  assert.equal(botVoice(bot({ effective_voice: "g", effective_voice_source: "global" })).voice, "g");
});

test("an llm-bawt without effective_voice falls back to the bot's own voice only", () => {
  assert.deepEqual(botVoice(bot({ default_voice: "own" })), { voice: "own", source: "bot" });
  assert.deepEqual(botVoice(bot({})), { voice: null, source: null });
});

test("no voice renders a visible reason, not controls", () => {
  const notice = (isAdmin: boolean) => renderToStaticMarkup(<MemoryRouter><NoVoiceNotice isAdmin={isAdmin} /></MemoryRouter>);
  assert.match(notice(true), /No voice/);
  assert.match(notice(true), /href="\/voice\/voices"/);
  assert.doesNotMatch(notice(true), /role="switch"/);
  // Someone who isn't an admin can't use TTS settings.
  assert.match(notice(false), /No voice is set for this bot\. Ask an admin to set one\./);
  assert.doesNotMatch(notice(false), /href=/);
});

test("playing covers both the streaming voice and bubble playback; stop stops both", () => {
  const calls: string[] = [];
  const idle = { stream: {}, bubble: {} };
  assert.equal(isVoicePlaying(idle, "b"), false);
  const state = {
    stream: { b: { active: true, stop: () => calls.push("stream"), prime: () => {}, status: "speaking" as const, error: null, speaking: true, getAnalyser: () => null, getSpokenText: () => null } },
    bubble: { b: { active: true, stop: () => calls.push("bubble") } },
  };
  assert.equal(isVoicePlaying(state, "b"), true);
  assert.equal(isVoicePlaying({ stream: {}, bubble: state.bubble }, "b"), true);
  assert.equal(isVoicePlaying(state, "other"), false);
  stopVoice(state, "b");
  assert.deepEqual(calls.sort(), ["bubble", "stream"]);
});

test("the stop button renders only while voice is playing", () => {
  const onStop = () => {};
  assert.equal(renderToStaticMarkup(<VoiceStopControl playing={false} onStop={onStop} />), "");
  assert.match(renderToStaticMarkup(<VoiceStopControl playing onStop={onStop} />), /aria-label="Stop audio"/);
  assert.match(renderToStaticMarkup(<VoiceStopControl playing onStop={onStop} />), /h-7 w-7/);
});

test("main-menu voice value prefers the display name and has a no-voice state", () => {
  assert.equal(voiceRowLabel("v1", [{ id: "v1", name: "Warm voice" }]), "Warm voice");
  assert.equal(voiceRowLabel("missing", []), "missing");
  assert.equal(voiceRowLabel(null, []), "No voice");
});

test("voice drill-in owns service, playback, volume and grouped voices, but not avatar", () => {
  const html = renderToStaticMarkup(
    <VoicePickerPanel
      ttsUp
      voices={[{ id: "v1", name: "Warm voice", provider: "moshi", description: null, extras: {} }]}
      voicesLoading={false}
      enabled
      onToggleEnabled={() => {}}
      volume={1}
      onVolumeChange={() => {}}
      speedControl={<p>the speed control</p>}
      speaking={false}
      onStop={() => {}}
      effectiveVoiceId="v1"
      botDefaultVoice="v1"
      defaultLabel="global default"
      hasOverride={false}
      onSelect={() => {}}
      onUseDefault={() => {}}
    />,
  );
  assert.match(html, /Voice service ready/);
  assert.match(html, /Speak responses/);
  assert.match(html, /Volume<[\s\S]*100%<\/span><\/label><p>the speed control<\/p>/, "right under Volume");
  assert.match(html, /Warm voice/);
  assert.match(html, /global default/);
  assert.doesNotMatch(html, /Show avatar/);
  // Available width belongs to the voice catalog, not an expanding volume slider.
  assert.match(html, /<div class="w-72 max-w-full[^"]*"><label/);
  assert.match(html, /columns-\[340px\]/);
});

test("a voice list still loading or not loaded says so instead of offering only the bot's own voice", () => {
  const render = (failed: boolean) => renderToStaticMarkup(
    <VoicePickerPanel
      ttsUp={null} voices={[{ id: "own", name: null, provider: "other", description: null, extras: {} }]} voicesLoading={!failed} voicesFailed={failed}
      enabled onToggleEnabled={() => {}} volume={1} onVolumeChange={() => {}} speaking={false} onStop={() => {}}
      effectiveVoiceId="own" botDefaultVoice="own" defaultLabel="default" hasOverride={false}
      onSelect={() => {}} onUseDefault={() => {}}
    />,
  );
  assert.match(render(true), /Couldn&#x27;t load voices\./);
  assert.doesNotMatch(render(true), /No voices|Loading voices|Checking voice/);
  assert.match(render(false), /Loading voices…/);
  assert.doesNotMatch(render(false), /No voices|Couldn&#x27;t/);
});

test("a saved override can always be cleared, even when it is the only voice", () => {
  assert.equal(overrideResetLabel(false, "own"), null);
  assert.equal(overrideResetLabel(true, "own"), "Use default voice");
  assert.equal(overrideResetLabel(true, null), "Clear voice (no default set)");
});

test("voice list groups in the /voice/voices provider order, catalog-missing rows last, with no nested scroller", () => {
  const v = (id: string, provider: string) => ({ id, name: id, provider, description: null, extras: {} });
  const voices = [v("m1", "moshi"), v("x", "other"), v("p1", "pocket"), v("g1", "grok"), v("m2", "moshi"), v("a1", "azure")];
  assert.deepEqual(
    groupVoicesByProvider(voices).map((g) => [g.provider, g.voices.map((x) => x.id)]),
    [["azure", ["a1"]], ["grok", ["g1"]], ["moshi", ["m1", "m2"]], ["pocket", ["p1"]], ["other", ["x"]]],
  );
  const html = renderToStaticMarkup(
    <VoicePickerPanel
      ttsUp voices={voices} voicesLoading={false} enabled onToggleEnabled={() => {}}
      volume={1} onVolumeChange={() => {}} speaking={false} onStop={() => {}}
      effectiveVoiceId="m1" botDefaultVoice="m1" defaultLabel="default" hasOverride={false}
      onSelect={() => {}} onUseDefault={() => {}}
    />,
  );
  // The popup body is the one scroller: no capped inner list (TASK-1767).
  assert.doesNotMatch(html, /max-h-/);
  assert.equal(html.match(/overflow-y-auto/g)?.length, 1);
});

test("picker find filters by provider and by name, id or description, keeping catalog order", () => {
  const v = (id: string, provider: string, name: string | null, description: string | null = null) =>
    ({ id, name, provider, description, extras: {} });
  const voices = [v("a1", "azure", "Jenny", "en-US warm"), v("m1", "moshi", "Narrator"), v("p1", "pocket", null), v("m2", "moshi", "Dwarf male")];
  const ids = (q: string, provider: string | null = null) => filterPickerVoices(voices, { query: q, provider }).map((x) => x.id);
  assert.deepEqual(ids(""), ["a1", "m1", "p1", "m2"]);
  assert.deepEqual(ids("  WARM "), ["a1"]);
  assert.deepEqual(ids("p1"), ["p1"]);
  assert.deepEqual(ids("", "moshi"), ["m1", "m2"]);
  assert.deepEqual(ids("dwarf", "azure"), []);
});

const savedOnly = (id: string): VoiceManagement => ({
  savedId: (voice) => (voice.id === id ? id : null), isDefault: () => false, deleteBlocked: () => null, rename: async () => {}, remove: async () => {}, speed: () => 1, setSpeed: async () => {}, speaking: () => null,
});

test("voice popup offers Add voice, close, find, provider chips, and Rename and Delete only on saved voices", () => {
  const v = (id: string, provider: string) => ({ id, name: `Voice ${id}`, provider, description: null, extras: {} });
  const html = renderToStaticMarkup(
    <VoicePickerPanel
      ttsUp voices={[v("m1", "moshi"), v("p1", "pocket"), v("p2", "pocket")]} voicesLoading={false} enabled onToggleEnabled={() => {}}
      volume={1} onVolumeChange={() => {}} speaking={false} onStop={() => {}}
      effectiveVoiceId="p1" botDefaultVoice="m1" defaultLabel="default" hasOverride
      onSelect={() => {}} onUseDefault={() => {}}
      manage={savedOnly("p2")}
      onAddVoice={() => {}} onClose={() => {}}
    />,
  );
  assert.match(html, />Add voice</);
  assert.match(html, /aria-label="Close"/);
  assert.match(html, /aria-label="Find a voice"/);
  assert.match(html, /All · 3/);
  assert.match(html, /Pocket[^<]* · 2/);
  assert.match(html, /Use default voice/);
  // Groups start collapsed (TASK-2934); a single provider shows its rows open.
  const rows = renderToStaticMarkup(
    <VoicePickerPanel
      ttsUp voices={[v("p1", "pocket"), v("p2", "pocket")]} voicesLoading={false} enabled onToggleEnabled={() => {}}
      volume={1} onVolumeChange={() => {}} speaking={false} onStop={() => {}}
      effectiveVoiceId="p1" botDefaultVoice="p2" defaultLabel="default" hasOverride
      onSelect={() => {}} onUseDefault={() => {}}
      manage={savedOnly("p2")}
      onAddVoice={() => {}} onClose={() => {}}
    />,
  );
  for (const action of ["Rename", "Delete"]) {
    assert.match(rows, new RegExp(`aria-label="${action} Voice p2"`));
    assert.doesNotMatch(rows, new RegExp(`aria-label="${action} Voice p1"`));
  }
  for (const id of ["p1", "p2"]) assert.match(rows, new RegExp(`aria-label="Star Voice ${id}"`));
  assert.match(rows, /aria-current="true"[^>]*data-voice-id="p1"|data-voice-id="p1"[^>]*aria-current="true"/);
});

test("provider groups all start collapsed; the selected group shows only its voice (TASK-2934)", () => {
  const v = (id: string, provider: string) => ({ id, name: `Voice ${id}`, provider, description: null, extras: {} });
  const html = renderToStaticMarkup(
    <VoicePickerPanel
      ttsUp voices={[v("m1", "moshi"), v("p1", "pocket"), v("a1", "azure")]} voicesLoading={false} enabled onToggleEnabled={() => {}}
      volume={1} onVolumeChange={() => {}} speaking={false} onStop={() => {}}
      effectiveVoiceId="p1" botDefaultVoice="m1" defaultLabel="default" hasOverride
      onSelect={() => {}} onUseDefault={() => {}}
    />,
  );
  // No full list is open: the selected voice sits alone under its collapsed header.
  assert.doesNotMatch(html, /data-voice-id=/);
  assert.doesNotMatch(html, /aria-expanded="true"/);
  assert.equal(html.match(/aria-expanded="false"/g)?.length, 4);
  assert.equal(html.match(/data-testid="collapsed-selected-voice"/g)?.length, 1);
  assert.match(html, /data-testid="collapsed-selected-voice"[^>]*>.*Voice p1/);
  assert.doesNotMatch(html, /Voice (m1|a1)/);
});

test("one tap flips a bot's voice; turning it on primes the output (TASK-3492)", () => {
  assert.deepEqual(speakToggleResult(true), { enabled: false, prime: false });
  assert.deepEqual(speakToggleResult(false), { enabled: true, prime: true });
});

test("TASK-2959: the call popup's voice list is one row showing the selected voice", () => {
  const v = (id: string, provider: string) => ({ id, name: `Voice ${id}`, provider, description: null, extras: {} });
  const html = renderToStaticMarkup(
    <VoicePickerPanel
      ttsUp voices={[v("m1", "moshi"), v("p1", "pocket"), v("p2", "pocket")]} voicesLoading={false} enabled onToggleEnabled={() => {}}
      volume={1} onVolumeChange={() => {}} speaking={false} onStop={() => {}}
      effectiveVoiceId="p1" botDefaultVoice="m1" defaultLabel="default" hasOverride
      onSelect={() => {}} onUseDefault={() => {}} onClose={() => {}} collapsible
    />,
  );
  assert.match(html, /data-testid="voice-row"[^>]*>.*Voice p1/);
  assert.match(html, /aria-expanded="false"[^>]*data-testid="voice-row"|data-testid="voice-row"[^>]*aria-expanded="false"|aria-expanded="false" aria-controls="voice-picker-list"/);
  assert.doesNotMatch(html, /aria-label="Find a voice"/);
  assert.doesNotMatch(html, /All · 3/);
  assert.doesNotMatch(html, /data-voice-id=/);
  assert.doesNotMatch(html, /Use default voice/);
});

test("picker narrows by scanned gender and favorites (TASK-2988)", () => {
  const v = (id: string, extras: Record<string, string | number>) => ({ id, name: id, provider: "moshi", description: null, extras });
  const voices = [
    v("a1", { gender: "female" }),
    v("a2", { gender: "female" }),
    v("b1", { gender: "male" }),
    v("c1", { gender: "unsure" }),
  ];
  const ids = (o: Parameters<typeof filterPickerVoices>[1]) => filterPickerVoices(voices, o).map((x) => x.id);
  assert.deepEqual(ids({ query: "", provider: null, gender: "female" }), ["a1", "a2"]);
  assert.deepEqual(ids({ query: "", provider: null, isFavorite: (x) => x.id === "b1" }), ["b1"]);
  assert.equal(voiceGender(voices[3]!), null);
  assert.equal(voiceGender({ ...voices[0]!, extras: { gender: "Male" } }), "male");
});
