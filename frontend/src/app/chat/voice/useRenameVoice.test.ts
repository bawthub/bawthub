import assert from "node:assert/strict";
import test from "node:test";
import type { TtsConfig } from "@/app/(app)/(dashboard)/tools/tts/ttsSettingsApi";
import type { MultiProviderVoice } from "../../BawtHubConfigurator";
import { canRenameVoice, defaultVoiceIds, deleteTarget, protectedVoiceIds, renameTarget } from "./useRenameVoice";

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
  assert.throws(() => deleteTarget(voice("grok", "eve"), config, new Set(["eve"])), /default voice/);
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
  assert.throws(() => deleteTarget(voice("pocket", "pocket:global"), globalCfg, guarded), /default voice/);
  assert.throws(() => deleteTarget(voice("grok", "eve"), globalCfg, guarded), /default voice/);
  // No bot inherits the global default: it is still protected by the global setting itself.
  assert.ok(defaultVoiceIds("pocket:global", []).includes("pocket:global"));
});

test("a Moshi catalog alias can't reach a protected saved row, in either direction", () => {
  // Codex r1 repro 2: catalog seed (path alias) resolves to the saved default row.
  const seed = voice("moshi", "seed", { path_on_server: "vctk/file.wav" });
  const savedDefault = protectedVoiceIds(["curated"], [seed], config);
  assert.throws(() => deleteTarget(seed, config, savedDefault), /default voice/);
  // The default is named by its catalog alias: the saved row itself is protected too.
  const aliasDefault = protectedVoiceIds(["seed"], [seed], config);
  assert.ok(aliasDefault.has("curated"));
  assert.throws(() => deleteTarget(voice("moshi", "curated", { path_on_server: "vctk/file.wav" }), config, aliasDefault), /default voice/);
});
