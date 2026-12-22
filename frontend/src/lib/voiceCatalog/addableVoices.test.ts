import assert from "node:assert/strict";
import test from "node:test";

import { buildAddableVoices, facetOptions, fetchGrokCatalog, filterAddableVoices, findDisabledVoice, pickerVoiceId, savedOnlyRows, visibleAddableVoices } from "./addableVoices";
import type { AzureCatalogVoice } from "./azureCatalog";
import type { VoiceEntry } from "./moshiVoiceLibrary";

const entry = (path: string, moshiReady: boolean): VoiceEntry => ({
  path, id: path.split("/").pop()!.replace(".wav", ""), label: path, category: "vctk", group: "VCTK", moshiReady,
});
const libraries = { vctk: [entry("vctk/p225.wav", true), entry("vctk/p234_enhanced.wav", false)], expresso: [], kyutai: [], ears: [] };
const azure: AzureCatalogVoice = { id: "en-US-Ava", name: "Ava", provider: "azure", description: null, extras: { locale: "en-US", gender: "Female" } };
const none = { moshiPaths: new Set<string>(), azureIds: new Set<string>(), grokIds: new Set<string>(), pocketIds: new Set<string>() };

test("embedded recordings are Moshi voices; every recording is a Pocket clone when Pocket is on", () => {
  const on = buildAddableVoices(libraries, [azure], { pocketOn: true, existing: none });
  assert.deepEqual(on.map((r) => r.key), ["moshi:vctk/p225.wav", "pocket:vctk/p225.wav", "pocket:vctk/p234_enhanced.wav", "azure:en-US-Ava"]);
  assert.deepEqual(on[2].audition, { kind: "pocket", entry: libraries.vctk[1] });
  const off = buildAddableVoices(libraries, null, { pocketOn: false, existing: none });
  assert.deepEqual(off.map((r) => r.provider), ["moshi"]);
});

test("rows already in the catalog are marked added", () => {
  const rows = buildAddableVoices(libraries, [azure], {
    pocketOn: true,
    existing: { moshiPaths: new Set(["vctk/p225.wav"]), azureIds: new Set(["en-US-Ava"]), grokIds: new Set<string>(), pocketIds: new Set(["pocket:p225", "pocket:p234_enhanced"]) },
  });
  assert.ok(rows.every((r) => r.added));
});

test("filter by provider and text", () => {
  const rows = buildAddableVoices(libraries, [azure], { pocketOn: true, existing: none });
  assert.deepEqual(filterAddableVoices(rows, { provider: "azure", query: "" }).map((r) => r.key), ["azure:en-US-Ava"]);
  assert.deepEqual(filterAddableVoices(rows, { provider: "pocket", query: "enhanced" }).map((r) => r.provider), ["pocket"]);
  assert.deepEqual(filterAddableVoices(rows, { provider: null, query: "" }), []);
});

test("gender, accent, style and Added facets narrow a provider's rows", () => {
  const lib = (path: string, gender: "female" | "male", accent: string, group: string): VoiceEntry =>
    ({ ...entry(path, true), category: "expresso", group, gender, accent });
  const rows = buildAddableVoices(
    { vctk: [], expresso: [lib("e/a.wav", "female", "American", "angry"), lib("e/b.wav", "male", "American", "calm"), lib("e/c.wav", "male", "Scottish", "calm")], kyutai: [], ears: [] },
    [azure],
    { pocketOn: false, existing: { ...none, moshiPaths: new Set(["e/c.wav"]) } },
  );
  const keys = (f: Parameters<typeof filterAddableVoices>[1]) => filterAddableVoices(rows, f).map((r) => r.key);
  assert.deepEqual(keys({ provider: "moshi", query: "", gender: "male" }), ["moshi:e/b.wav", "moshi:e/c.wav"]);
  assert.deepEqual(keys({ provider: "moshi", query: "", gender: "male", accent: "Scottish" }), ["moshi:e/c.wav"]);
  assert.deepEqual(keys({ provider: "moshi", query: "", style: "angry" }), ["moshi:e/a.wav"]);
  assert.deepEqual(keys({ provider: "moshi", query: "", addedOnly: true }), ["moshi:e/c.wav"]);
  assert.deepEqual(keys({ provider: "azure", query: "", gender: "female", accent: "en-US" }), ["azure:en-US-Ava"]);
  assert.deepEqual(facetOptions(rows.filter((r) => r.provider === "moshi"), "style"), [{ value: "calm", count: 2 }, { value: "angry", count: 1 }]);
});

test("Grok searches newly discovered voices without changing an existing selection", () => {
  const rows = buildAddableVoices(libraries, null, {
    pocketOn: false, existing: { ...none, grokIds: new Set(["eve"]) },
    grokVoices: [{ id: "eve", name: "Eve" }, { id: "ara", name: "Ara" }, { id: "glimmer", name: "Glimmer" }],
  });
  const grok = filterAddableVoices(rows, { provider: "grok", query: "glimmer" });
  assert.equal(grok.length, 1);
  assert.deepEqual(grok[0].audition, { kind: "engine", provider: "grok", voice: "glimmer" });
  assert.equal(rows.find((row) => row.key === "grok:eve")?.added, true);
  assert.equal(pickerVoiceId([{ id: "eve", provider: "grok" }], { provider: "grok", id: "eve" }), "eve");
});

test("Scan crosses a large catalog without mounting all preceding rows", () => {
  const rows = Array.from({ length: 1604 }, (_, index) => ({ key: `voice:${index}` })) as ReturnType<typeof buildAddableVoices>;
  assert.deepEqual(visibleAddableVoices(rows, 30, "voice:1603").map((row) => row.key),
    [...rows.slice(0, 30).map((row) => row.key), "voice:1603"]);
  assert.equal(visibleAddableVoices(rows, 60, "voice:12").length, 60);
  assert.equal(visibleAddableVoices(rows, 30, null).length, 30);
});

test("Grok Add fetches the full available catalog after a voice is curated", async () => {
  const requests: string[] = [];
  const fetchFn = async (input: string | URL | Request) => {
    const url = String(input);
    requests.push(url);
    return Response.json({ voices: url.includes("all=true") ? [{ id: "ara", name: "Ara" }] : [{ id: "eve", name: "Eve" }] });
  };
  assert.deepEqual(await fetchGrokCatalog("/api", fetchFn as typeof fetch), [{ id: "ara", name: "Ara" }]);
  assert.equal(requests.length, 1);
  assert.match(requests[0], /provider=grok&only_available=true&all=true&refresh=true/);
});

test("an added Moshi voice is found by path, others by id; missing is null", () => {
  const catalog = [
    { id: "vctk-p225-seed", provider: "moshi", extras: { path_on_server: "vctk/p225.wav" } },
    { id: "pocket:p234_enhanced", provider: "pocket", extras: {} },
  ];
  assert.equal(pickerVoiceId(catalog, { provider: "moshi", id: "p225", path: "vctk/p225.wav" }), "vctk-p225-seed");
  assert.equal(pickerVoiceId(catalog, { provider: "pocket", id: "pocket:p234_enhanced" }), "pocket:p234_enhanced");
  assert.equal(pickerVoiceId(catalog, { provider: "azure", id: "en-US-Ava" }), null);
});

test("a disabled curated voice is found so Add re-enables it instead of counting it added", () => {
  const rows = buildAddableVoices(libraries, [azure], { pocketOn: true, existing: none });
  const providers = {
    moshi: { voices: [{ id: "vctk-p225-seed", name: "p225", enabled: false, config: { path_on_server: "vctk/p225.wav" } }] },
    azure: { voices: [{ id: "en-US-Ava", name: "Ava", enabled: true, config: {} }] },
    grok: { voices: [] },
    pocket: { voices: [{ id: "pocket:p234_enhanced", name: "p234", enabled: false, config: { voice_id: "p234_enhanced" } }] },
  };
  assert.equal(findDisabledVoice(rows[0], providers)?.id, "vctk-p225-seed");
  assert.equal(findDisabledVoice(rows[2], providers)?.id, "pocket:p234_enhanced");
  assert.equal(findDisabledVoice(rows[3], providers), null);
});

test("saved voices no catalog lists still show, as added, once each", () => {
  const existing = { ...none, moshiPaths: new Set(["vctk/p225.wav"]), azureIds: new Set(["en-US-Ava"]) };
  const rows = buildAddableVoices(libraries, [azure], { pocketOn: false, existing });
  const extra = savedOnlyRows(rows, [
    { provider: "moshi", id: "any-id", name: "Listed", path: "vctk/p225.wav" },
    { provider: "moshi", id: "gone", name: "Gone", path: "custom/gone.wav" },
    { provider: "azure", id: "en-US-Ava", name: "Ava" },
    { provider: "pocket", id: "pocket:melina", name: "Melina" },
  ]);
  assert.deepEqual(extra.map((r) => r.key), ["saved:moshi:gone", "saved:pocket:pocket:melina"]);
  assert.ok(extra.every((r) => r.added));
  assert.equal(findDisabledVoice(extra[0], { moshi: { voices: [] }, azure: { voices: [] }, grok: { voices: [] } }), null);
  assert.equal(filterAddableVoices([...rows, ...extra], { provider: "pocket", query: "", addedOnly: true }).length, 1);
});
