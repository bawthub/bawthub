import assert from "node:assert/strict";
import test from "node:test";

import { pocketCloneRow } from "./addableVoices";
import { auditionKey } from "./audition";
import { breadcrumbs, fetchLocalListing, localFileUrl, localVoiceEntry, localVoiceId } from "./localVoiceLibrary";
import { pocketCloneForm, pocketVoiceId, referenceSource } from "./moshiVoiceLibrary";

const BACKEND = "https://voice.example";
const file = { name: "dwarf-male-grim.wav", path: "Collection - Spoken/Dwarf/dwarf-male-grim.wav", size: 4 };

test("breadcrumbs each folder level", () => {
  assert.deepEqual(breadcrumbs(""), []);
  assert.deepEqual(breadcrumbs("A b/C"), [{ name: "A b", path: "A b" }, { name: "C", path: "A b/C" }]);
});

test("a local file is a clone-only entry that downloads from the backend", () => {
  const entry = localVoiceEntry(BACKEND, file);
  assert.equal(entry.category, "local");
  assert.equal(entry.group, "Dwarf");
  assert.equal(entry.label, "dwarf male grim");
  assert.equal(entry.moshiReady, false);
  assert.equal(entry.referenceUrl, localFileUrl(BACKEND, file.path));
  assert.equal(entry.referenceUrl, `${BACKEND}/v1/tts/library/local/file?path=Collection%20-%20Spoken%2FDwarf%2Fdwarf-male-grim.wav`);
  assert.equal(referenceSource(entry), `local library ${file.path}`);
  assert.equal(pocketVoiceId(entry), entry.id);
  assert.match(entry.id, /^local_dwarf_dwarf-male-grim_[0-9a-z]{11}$/);
});

const POCKET_ID = /^[a-z][a-z0-9_-]{0,63}$/;

test("local ids are Pocket-valid, readable and stable", () => {
  assert.match(localVoiceId("a/b/Human/x.wav"), /^local_human_x_[0-9a-z]{11}$/);
  assert.match(localVoiceId("top.wav"), /^local_top_[0-9a-z]{11}$/);
  assert.equal(localVoiceId("a/b/Human/x.wav"), localVoiceId("a/b/Human/x.wav"));
  const long = localVoiceId(`d/${"n".repeat(100)}.wav`);
  assert.equal(long.length, 64);
  for (const id of [long, localVoiceId("Ünïcode Földer/Sprëch.wav"), localVoiceId("9/1.wav")]) {
    assert.match(id, POCKET_ID);
  }
});

test("distinct library files never share an id", () => {
  const paths = [
    "Collection A/Human/male.wav",
    "Collection B/Human/male.wav",
    `d/${"n".repeat(80)}-one.wav`,
    `d/${"n".repeat(80)}-two.wav`,
    "x/a b.wav",
    "x/a_b.wav",
    "Human/male.wav",
    "human/male.wav",
    "Human/male.WAV",
    "Human/male",
  ];
  const ids = paths.map((p) => pocketVoiceId(localVoiceEntry(BACKEND, { name: p.split("/").pop()!, path: p, size: 1 })));
  assert.equal(new Set(ids).size, paths.length);
});

test("a same-named file in another collection is not marked added", () => {
  const a = localVoiceEntry(BACKEND, { name: "male.wav", path: "Collection A/Human/male.wav", size: 1 });
  const b = localVoiceEntry(BACKEND, { name: "male.wav", path: "Collection B/Human/male.wav", size: 1 });
  const registered = new Set([`pocket:${pocketVoiceId(a)}`]);
  assert.equal(pocketCloneRow(a, registered).added, true);
  assert.equal(pocketCloneRow(b, registered).added, false);
});

test("local auditions and rows don't collide with a Kyutai sample of the same path", () => {
  const entry = { ...localVoiceEntry(BACKEND, file), path: "vctk/p225_023.wav" };
  const kyutai = { ...entry, referenceUrl: undefined, sourceLabel: undefined, category: "vctk" as const };
  assert.notEqual(auditionKey({ kind: "pocket", entry }), auditionKey({ kind: "pocket", entry: kyutai }));
  assert.notEqual(pocketCloneRow(entry, new Set()).key, pocketCloneRow(kyutai, new Set()).key);
  assert.equal(pocketCloneRow(entry, new Set()).detail, "Local · Dwarf");
  assert.equal(pocketCloneRow(entry, new Set([`pocket:${pocketVoiceId(entry)}`])).added, true);
});

test("a local clone registers with its local provenance", async () => {
  const entry = localVoiceEntry(BACKEND, file);
  const calls: unknown[] = [];
  const fetchFn = (async (url: unknown) => {
    calls.push(url);
    return new Response(new Blob([new Uint8Array([1, 2, 3, 4])]));
  }) as typeof fetch;
  const form = await pocketCloneForm(entry, fetchFn);
  assert.deepEqual(calls, [entry.referenceUrl]);
  assert.equal(form.get("source_label"), `local library ${file.path}`);
  assert.equal(form.get("voice_id"), entry.id);
});

test("a failed listing surfaces the backend's reason", async () => {
  const fetchFn = (async () => new Response(JSON.stringify({ detail: "Invalid library path" }), { status: 400 })) as typeof fetch;
  await assert.rejects(fetchLocalListing(BACKEND, "..", fetchFn), /Invalid library path/);
});
