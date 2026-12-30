import assert from "node:assert/strict";
import test from "node:test";
import type { TtsConfig } from "@/app/(app)/(dashboard)/tools/tts/ttsSettingsApi";
import type { MultiProviderVoice } from "../../BawtHubConfigurator";
import { canRenameVoice, defaultVoiceIds, deleteTarget, mixUsing, protectedVoiceIds, removeBlockReason, renameTarget, savedVoiceAliases, savedVoiceRow } from "./useRenameVoice";

const config = { providers: {
  moshi: { voices: [{ id: "curated", name: "Old", enabled: true, config: { path_on_server: "vctk/file.wav" } }] },
  pocket: { voices: [{ id: "pocket:mine", name: "Old", enabled: true, config: { voice_id: "mine", source_sha256: "a", state_sha256: "b" } }] },
  azure: { voices: [{ id: "cloud", name: "Old", enabled: true, config: { style: "calm" } }] },
  grok: { voices: [{ id: "eve", name: "Old", enabled: true, config: {} }] },
} } as unknown as TtsConfig;
const voice = (provider: string, id: string, extras: MultiProviderVoice["extras"] = {}): MultiProviderVoice =>
  ({ provider, id, name: "Generic", description: null, extras });

test("rename keeps curated IDs and provider config, including Moshi seed path alias", () => {
  assert.deepEqual(renameTarget(voice("moshi", "seed", { path_on_server: "vctk/file.wav" }), config),
    { provider: "moshi", id: "curated", enabled: true, config: { path_on_server: "vctk/file.wav" } });
  assert.deepEqual(renameTarget(voice("azure", "cloud"), config).config, { style: "calm" });
  assert.deepEqual(renameTarget(voice("pocket", "pocket:mine"), config).config,
    { voice_id: "mine", source_sha256: "a", state_sha256: "b" });
  assert.deepEqual(renameTarget(voice("grok", "eve"), config),
    { provider: "grok", id: "eve", enabled: true, config: {} });
});

test("rename never creates a curated row: unadded voices must be added first", () => {
  assert.equal(canRenameVoice(voice("other", "x")), false);
  assert.throws(() => renameTarget(voice("other", "x"), config));
  for (const candidate of [
    voice("pocket", "pocket:missing"),
    voice("moshi", "seed"),
    voice("moshi", "different", { path_on_server: "vctk/other.wav" }),
    voice("azure", "new-cloud"),
    voice("grok", "ara"),
  ]) {
    assert.throws(() => renameTarget(candidate, config), /Add this voice first/);
  }
  const emptyGrok = { ...config, providers: { ...config.providers, grok: { ...config.providers.grok, voices: [] } } };
  assert.throws(() => renameTarget(voice("grok", "eve"), emptyGrok), /Add this voice first/);
});

test("delete targets only added voices, by their saved ID, and never a default", () => {
  const none = new Set<string>();
  assert.deepEqual(deleteTarget(voice("moshi", "seed", { path_on_server: "vctk/file.wav" }), config, none),
    { provider: "moshi", id: "curated", enabled: true, config: { path_on_server: "vctk/file.wav" } });
  assert.equal(deleteTarget(voice("pocket", "pocket:mine"), config, new Set(["eve"])).id, "pocket:mine");
  assert.throws(() => deleteTarget(voice("grok", "eve"), config, new Set(["eve"])), /voice is in use/);
  for (const candidate of [voice("other", "x"), voice("azure", "new-cloud"), voice("moshi", "seed")]) {
    assert.throws(() => deleteTarget(candidate, config, none), /Only voices you added/);
  }
});

test("the global default and every bot's default are protected, not just the open bot's", () => {
  // Codex r1 repro 1: the open bot owns pocket:mine, the global default is a different saved clone.
  const globalCfg = { providers: { ...config.providers, pocket: { voices: [
    ...config.providers.pocket!.voices, { id: "pocket:global", name: "G", enabled: true, config: {} },
  ] } } } as unknown as TtsConfig;
  const ids = defaultVoiceIds("pocket:global", [
    { default_voice: "pocket:mine", effective_voice: "pocket:mine" },
    { default_voice: null, effective_voice: "pocket:global" },
    { default_voice: "eve", effective_voice: "eve" },
  ]);
  assert.deepEqual(ids, ["pocket:global", "pocket:mine", "eve"]);
  const guarded = protectedVoiceIds(ids, [], globalCfg);
  assert.throws(() => deleteTarget(voice("pocket", "pocket:global"), globalCfg, guarded), /voice is in use/);
  assert.throws(() => deleteTarget(voice("grok", "eve"), globalCfg, guarded), /voice is in use/);
  // No bot inherits the global default: it is still protected by the global setting itself.
  assert.ok(defaultVoiceIds("pocket:global", []).includes("pocket:global"));
});

test("a Moshi catalog alias can't reach a protected saved row, in either direction", () => {
  // Codex r1 repro 2: catalog seed (path alias) resolves to the saved default row.
  const seed = voice("moshi", "seed", { path_on_server: "vctk/file.wav" });
  const savedDefault = protectedVoiceIds(["curated"], [seed], config);
  assert.throws(() => deleteTarget(seed, config, savedDefault), /voice is in use/);
  // The default is named by its catalog alias: the saved row itself is protected too.
  const aliasDefault = protectedVoiceIds(["seed"], [seed], config);
  assert.ok(aliasDefault.has("curated"));
  assert.throws(() => deleteTarget(voice("moshi", "curated", { path_on_server: "vctk/file.wav" }), config, aliasDefault), /voice is in use/);
});

test("TASK-3711: a default says why it can't be removed; a voice that isn't added offers nothing", () => {
  const eve = voice("grok", "eve");
  assert.equal(removeBlockReason(eve, config, new Set()), null);
  assert.match(removeBlockReason(eve, config, new Set(["eve"])) ?? "", /voice is in use/);
  assert.equal(removeBlockReason(voice("grok", "ara"), config, new Set()), undefined);
});

test("TASK-3711: removing a saved voice also clears chats that picked it by its catalog ID", () => {
  const seed = voice("moshi", "seed", { path_on_server: "vctk/file.wav" });
  assert.deepEqual([...savedVoiceAliases({ provider: "moshi", id: "curated" }, [seed, voice("grok", "eve")], config)], ["curated", "seed"]);
});

test("TASK-3711: with two saved voices on one recording, the exact one is edited", () => {
  const twin = { id: "second", name: "Twin", enabled: true, config: { path_on_server: "vctk/file.wav" } };
  const two = { providers: { ...config.providers, moshi: { voices: [...config.providers.moshi.voices, twin] } } } as unknown as TtsConfig;
  assert.equal(savedVoiceRow(voice("moshi", "second", { path_on_server: "vctk/file.wav" }), two)?.id, "second");
});

test("TASK-3829: a saved mix's ingredient stays until the mix lets go of it, unless a twin covers the recording", () => {
  const mix = { id: "mix-warm", name: "Warm mix", enabled: true, config: { path_on_server: "mix/warm.wav", mix: [{ path: "vctk/file.wav", weight: 1 }] } };
  const twin = { id: "second", name: "Twin", enabled: true, config: { path_on_server: "vctk/file.wav" } };
  const withRows = (...rows: object[]) => ({ providers: { ...config.providers, moshi: { voices: [...config.providers.moshi.voices, ...rows] } } }) as unknown as TtsConfig;
  const seed = voice("moshi", "seed", { path_on_server: "vctk/file.wav" });
  assert.match(removeBlockReason(seed, withRows(mix), new Set()) ?? "", /Your mix “Warm mix” uses this voice/);
  assert.throws(() => deleteTarget(seed, withRows(mix), new Set()), /Warm mix/);
  assert.equal(removeBlockReason(seed, withRows(mix, twin), new Set()), null);
  assert.equal(mixUsing({ provider: "moshi", id: "mix-warm" }, withRows(mix)), null);
});

test("TASK-3829: a confirmation acts only on the saved voice it opened on, never its twin", () => {
  const seed = voice("moshi", "seed", { path_on_server: "vctk/file.wav" });
  const twin = { id: "second", name: "Twin", enabled: true, config: { path_on_server: "vctk/file.wav" } };
  const rows = (...voices: object[]) => ({ providers: { ...config.providers, moshi: { voices } } }) as unknown as TtsConfig;
  const both = rows(...config.providers.moshi.voices, twin);
  assert.equal(deleteTarget(seed, both, new Set(), "second").id, "second");
  // Another window deleted "curated"; only its twin is left.
  for (const row of [seed, voice("moshi", "curated", { path_on_server: "vctk/file.wav" })]) {
    assert.throws(() => deleteTarget(row, rows(twin), new Set(), "curated"), /already deleted/);
    assert.throws(() => renameTarget(row, rows(twin), "curated"), /already deleted/);
  }
  assert.throws(() => deleteTarget(seed, both, new Set(["second"]), "second"), /voice is in use/);
});
