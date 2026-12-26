import assert from "node:assert/strict";
import test from "node:test";

import {
  MOSHI_LIBRARIES,
  fetchLibraryFiles,
  offerableVoiceFiles,
  nextPageUrl,
  parseEars,
  parseExpresso,
  parseKyutaiPicks,
  parseVctk,
  pocketCloneForm,
  pocketVoiceId,
  readableStem,
  type HfFile,
} from "./moshiVoiceLibrary";

const file = (path: string): HfFile => ({ path, type: "file", size: 1 });
const dir = (path: string): HfFile => ({ path, type: "directory", size: 0 });
// The suffix comes from GET /v1/tts/admin/config; any value works here.
const SUFFIX = ".sig@1.safetensors";
const voice = (path: string): HfFile[] => [file(path), file(path + SUFFIX)];

test("embedded audio is a Moshi voice; an embedding-less WAV is clone-only (TASK-1791)", () => {
  const listing = [
    ...voice("vctk/p225_023.wav"),
    file("vctk/p225_023_enhanced.wav"), // no embedding → Moshi would fall back
    file("unmute-prod-website/no-embedding.mp3"), // not WAV → Pocket can't take it
    ...voice("unmute-prod-website/developer-1.mp3"),
    dir("unmute-prod-website/freesound"),
  ];
  assert.deepEqual(offerableVoiceFiles(listing, SUFFIX).map((f) => [f.path, f.moshiReady]), [
    ["vctk/p225_023.wav", true],
    ["vctk/p225_023_enhanced.wav", false],
    ["unmute-prod-website/developer-1.mp3", true],
  ]);
  // Whatever the backend says the suffix is wins: a stale one marks nothing ready.
  assert.ok(offerableVoiceFiles(listing, ".other.safetensors").every((f) => !f.moshiReady));
});

test("VCTK and Expresso keep file-stem ids (curated rows and bots reference them)", () => {
  const vctk = parseVctk([...voice("vctk/p226_023.wav"), ...voice("vctk/p225_023.wav"), file("vctk/p225_023_enhanced.wav")], "vctk", SUFFIX);
  assert.deepEqual(vctk.map((v) => [v.id, v.label, v.moshiReady]), [
    ["p225_023", "p225 · Southern England", true],
    ["p225_023_enhanced", "p225 · Southern England · enhanced", false],
    ["p226_023", "p226 · Surrey", true],
  ]);
  assert.deepEqual([vctk[0].gender, vctk[0].accent, vctk[2].gender], ["female", "English", "male"]);
  const [ex] = parseExpresso(voice("expresso/ex03-ex01_angry_001_channel1_201s.wav"), "expresso", SUFFIX);
  assert.deepEqual([ex.id, ex.label, ex.group, ex.gender], ["ex03-ex01_angry_001_channel1_201s", "ex03 · angry", "angry", "male"]);
});

test("Expresso names the speaking channel's speaker and keeps every label unique", () => {
  const ex = parseExpresso([
    ...voice("expresso/ex03-ex01_angry_001_channel1_201s.wav"),
    ...voice("expresso/ex04-ex02_angry_001_channel1_119s.wav"),
    ...voice("expresso/ex03-ex01_laughing_001_channel1_188s.wav"),
    ...voice("expresso/ex03-ex02_laughing_001_channel1_248s.wav"),
    ...voice("expresso/ex03-ex02_sad-sympathetic_001_channel2_400s.wav"),
  ], "expresso", SUFFIX);
  assert.deepEqual(ex.map((v) => [v.label, v.gender]), [
    ["ex03 · angry", "male"],
    ["ex04 · angry", "female"],
    ["ex03 · laughing (with ex01)", "male"],
    ["ex03 · laughing (with ex02)", "male"],
    ["ex02 · sad / sympathetic", "female"],
  ]);
});

test("Kyutai picks: readable labels, featured before subfolders, ids unique vs VCTK", () => {
  const root = "unmute-prod-website";
  const picks = parseKyutaiPicks([
    ...voice(`${root}/freesound/519189_request-42---hmm-i-dont-knowwav.mp3`),
    ...voice(`${root}/p329_022.wav`),
    ...voice(`${root}/developer-1.mp3`),
    dir(`${root}/freesound`),
  ], root, SUFFIX);
  assert.deepEqual(picks.map((v) => [v.group, v.label, v.id]), [
    ["featured", "developer 1", "kyutai_developer-1"],
    ["featured", "p329 022", "kyutai_p329_022"],
    ["freesound", "request 42 hmm i dont know", "kyutai_freesound_519189_request-42---hmm-i-dont-knowwav"],
  ]);
  assert.ok(picks.every((v) => v.category === "kyutai"));
});

test("readableStem strips source-id prefixes and the doubled wav of mp3 re-encodes", () => {
  assert.equal(readableStem("440565_why-is-there-educationwav"), "why is there education");
  assert.equal(readableStem("ex04_narration_longform_00001"), "ex04 narration longform 00001");
});

test("EARS: speaker labels, freeform first then emotions, per-speaker unique ids", () => {
  const ears = parseEars([
    dir("ears/p003"),
    ...voice("ears/p031/emo_anger_freeform.wav"),
    ...voice("ears/p003/freeform_speech_01.wav"),
    ...voice("ears/p001/freeform_speech_01.wav"),
  ], "ears", SUFFIX);
  assert.deepEqual(ears.map((v) => [v.group, v.label, v.id]), [
    ["freeform", "p001", "ears_p001_freeform_speech_01"],
    ["freeform", "p003", "ears_p003_freeform_speech_01"],
    ["anger", "p031 · anger", "ears_p031_emo_anger_freeform"],
  ]);
});

test("library table wires the two new tabs to recursive listings", () => {
  const keys = MOSHI_LIBRARIES.map((l) => [l.key, l.label, l.recursive]);
  assert.deepEqual(keys, [
    ["vctk", "VCTK", false],
    ["expresso", "Expresso", false],
    ["kyutai", "Kyutai picks", true],
    ["ears", "EARS", true],
  ]);
});

test("nextPageUrl reads rel=next from a Link header", () => {
  assert.equal(nextPageUrl('<https://h/x?cursor=a>; rel="next"'), "https://h/x?cursor=a");
  assert.equal(nextPageUrl('<https://h/p>; rel="prev"'), null);
  assert.equal(nextPageUrl(null), null);
});

test("fetchLibraryFiles follows pagination and reports the failing library", async () => {
  const urls: string[] = [];
  const pages: Record<string, { body: HfFile[]; link?: string }> = {
    "https://huggingface.co/api/models/kyutai/tts-voices/tree/main/ears?recursive=true": {
      body: [file("ears/p001/a.wav")],
      link: '<https://huggingface.co/next-page>; rel="next"',
    },
    "https://huggingface.co/next-page": { body: [file("ears/p002/b.wav")] },
  };
  const fakeFetch = (async (input: string) => {
    urls.push(input);
    const page = pages[input];
    if (!page) return new Response("nope", { status: 500 });
    return new Response(JSON.stringify(page.body), { headers: page.link ? { link: page.link } : {} });
  }) as unknown as typeof fetch;
  const files = await fetchLibraryFiles({ dir: "ears", recursive: true, label: "EARS" }, fakeFetch);
  assert.deepEqual(files.map((f) => f.path), ["ears/p001/a.wav", "ears/p002/b.wav"]);
  assert.equal(urls.length, 2);
  await assert.rejects(fetchLibraryFiles({ dir: "vctk", recursive: false, label: "VCTK" }, fakeFetch), /VCTK fetch failed \(500\)/);
});

test("Pocket clone form: valid voice id, the library WAV, explicit attestation", async () => {
  const [v] = parseVctk([file("vctk/P234_023_enhanced.wav")], "vctk", SUFFIX);
  assert.equal(pocketVoiceId(v), "p234_023_enhanced");
  const urls: string[] = [];
  const fakeFetch = (async (u: string) => { urls.push(u); return new Response(new Uint8Array([1, 2, 3])); }) as unknown as typeof fetch;
  const form = await pocketCloneForm(v, fakeFetch);
  assert.deepEqual(urls, ["https://huggingface.co/kyutai/tts-voices/resolve/main/vctk/P234_023_enhanced.wav"]);
  assert.equal(form.get("voice_id"), "p234_023_enhanced");
  assert.equal(form.get("consent_attested"), "true");
  assert.equal((form.get("reference") as File).size, 3);
  const missing = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
  await assert.rejects(pocketCloneForm(v, missing), /Could not download/);
});
