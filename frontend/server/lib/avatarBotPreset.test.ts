import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { AvatarPresetError, applyBotPreset, botAvatarModel, listBotPresets } from "./avatarBotPreset";

const PRESETS = [
  { id: "p1", modelPath: "/models/sample.vrm", name: "Sweater", description: "grey sweater, jeans", sortOrder: 0, meshVisibility: { Coat: false }, morphOverrides: { "Body::Smile": 0.5 }, materialOverrides: null },
  { id: "p2", modelPath: "/models/sample.vrm", name: "Dress", description: null, sortOrder: 1, meshVisibility: { Dress: true }, morphOverrides: {}, materialOverrides: { shininess: 1 } },
];

function fakeDb(opts: { linked?: string; pref?: string; active?: string } = {}) {
  const upsert = mock.fn(async (_args: unknown) => ({}));
  const db = {
    avatarSettings: {
      findFirst: async () => (opts.linked ? { modelPath: opts.linked } : null),
      findUnique: async () => ({ modelPath: "/models/sample.vrm", activePresetId: opts.active ?? null, meshVisibility: { Hat: true, Coat: true } }),
      upsert,
    },
    avatarSettingsPreset: { findMany: async () => PRESETS },
    userPreference: { findUnique: async () => (opts.pref === undefined ? null : { value: opts.pref }) },
  };
  const tx = { ...db, $executeRaw: async () => 0 };
  return { db: { ...db, $transaction: (run: (t: typeof tx) => unknown) => run(tx) } as never, upsert };
}

describe("bot avatar presets (TASK-3460)", () => {
  it("uses the model linked to the bot before the user's shown model", async () => {
    assert.equal(await botAvatarModel(fakeDb({ linked: "/models/linked.vrm", pref: '"/models/sample.vrm"' }).db, "u", "b"), "/models/linked.vrm");
    assert.equal(await botAvatarModel(fakeDb({ pref: '"/models/sample.vrm"' }).db, "u", "b"), "/models/sample.vrm");
    assert.equal(await botAvatarModel(fakeDb().db, "u", "b"), null);
  });

  it("lists presets with their descriptions and the active one", async () => {
    assert.deepEqual(await listBotPresets("u", "b", fakeDb({ pref: '"/models/sample.vrm"', active: "p2" }).db),
      { modelPath: "/models/sample.vrm", presets: [{ name: "Sweater", description: "grey sweater, jeans" }, { name: "Dress" }], active: "Dress" });
  });

  it("applies a preset by name, case-insensitively, and tells viewers", async () => {
    const { db, upsert } = fakeDb({ pref: '"/models/sample.vrm"' });
    const publish = mock.fn(async (_evt: Record<string, unknown>) => {});
    const out = await applyBotPreset("u", "b", " sweater ", db, publish);
    assert.equal(out.applied, "Sweater");
    assert.equal(upsert.mock.callCount(), 1);
    const update = (upsert.mock.calls[0].arguments[0] as { update: Record<string, unknown> }).update;
    assert.equal(update.activePresetId, "p1");
    assert.deepEqual(update.meshVisibility, { Hat: true, Coat: false });
    assert.deepEqual(update.morphOverrides, { "Body::Smile": 0.5 });
    assert.equal(publish.mock.callCount(), 1);
    const evt = publish.mock.calls[0].arguments[0];
    assert.equal(evt._type, "avatar_preset_changed");
    assert.equal(evt.user_id, "u");
    assert.equal(evt.by, "b");
    assert.equal(evt.modelPath, "/models/sample.vrm");
  });

  it("refuses an unknown preset and lists the real ones", async () => {
    const publish = mock.fn(async () => {});
    await assert.rejects(applyBotPreset("u", "b", "Cape", fakeDb({ pref: '"/models/sample.vrm"' }).db, publish), /Presets: Sweater, Dress/);
    assert.equal(publish.mock.callCount(), 0);
  });

  it("refuses when the bot has no avatar", async () => {
    await assert.rejects(listBotPresets("u", "b", fakeDb().db), (e) => e instanceof AvatarPresetError);
  });
});
