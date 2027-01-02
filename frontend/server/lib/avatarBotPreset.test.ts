import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { AvatarFileError } from "@/lib/avatarFileCheck";
import { AvatarPresetError, changeBotAvatar, listBotPresets } from "./avatarBotPreset";

const PRESETS = [
  { id: "p1", modelPath: "/models/sample.vrm", name: "Sweater", description: "grey sweater, jeans", sortOrder: 0, meshVisibility: { Coat: false }, morphOverrides: { "Body::Smile": 0.5 }, materialOverrides: null },
  { id: "p2", modelPath: "/models/sample.vrm", name: "Dress", description: null, sortOrder: 1, meshVisibility: { Dress: true }, morphOverrides: {}, materialOverrides: { shininess: 1 } },
];

const MODELS = [
  { name: "MossFox", path: "/models/sample.vrm", hasPhoto: false },
  { name: "Night Owl (VRM)", path: "/models/owl/owl.vrm", hasPhoto: false },
  { name: "Robot (GLB)", path: "/models/robot/robot.glb", hasPhoto: false },
  { name: "Robot (VRM)", path: "/models/robot/robot.vrm", hasPhoto: false },
];
const models = () => MODELS;

function fakeDb(opts: { pref?: string; active?: string; pins?: Record<string, string> } = {}) {
  const upsert = mock.fn(async (_args: unknown) => ({}));
  const savePref = mock.fn(async (_args: { update: { value: string } }) => ({}));
  const db = {
    avatarSettings: {
      findUnique: async () => ({ modelPath: "/models/sample.vrm", activePresetId: opts.active ?? null, meshVisibility: { Hat: true, Coat: true } }),
      upsert,
    },
    avatarSettingsPreset: { findMany: async (q: { where: { modelPath: string } }) => PRESETS.filter((p) => p.modelPath === q.where.modelPath) },
    userPreference: {
      findUnique: async (q: { where: { entityId_key: { key: string } } }) => {
        const value = q.where.entityId_key.key === "avatar-bot-pins" ? opts.pins && JSON.stringify(opts.pins) : opts.pref;
        return value === undefined ? null : { value };
      }, upsert: savePref },
  };
  const tx = { ...db, $executeRaw: async () => 0 };
  const savePin = mock.fn(async (_sql: unknown, ..._values: unknown[]) => []);
  return { db: { ...db, $queryRaw: savePin, $transaction: (run: (t: typeof tx) => unknown) => run(tx) } as never, upsert, savePref, savePin };
}
const SHOWN = { pref: '"/models/sample.vrm"' };
function publisher() {
  return { model: mock.fn(async (_user: string, _path: string | null, _only?: object) => {}), preset: mock.fn(async (_evt: Record<string, unknown>) => {}) };
}

describe("bot avatar presets (TASK-3460)", () => {
  it("lists the avatars, the one shown, its presets with descriptions and the active one", async () => {
    assert.deepEqual(await listBotPresets("u", "b", fakeDb({ ...SHOWN, active: "p2" }).db, models), {
      avatar: "MossFox", avatars: MODELS.map((m) => m.name),
      presets: [{ name: "Sweater", description: "grey sweater, jeans" }, { name: "Dress" }], active: "Dress",
    });
  });

  it("still lists the avatars when none is chosen yet", async () => {
    const out = await listBotPresets("u", "b", fakeDb().db, models);
    assert.equal(out.avatar, null);
    assert.equal(out.avatars.length, MODELS.length);
  });

  it("applies a preset by name, case-insensitively, and tells viewers", async () => {
    const { db, upsert, savePref } = fakeDb(SHOWN);
    const publish = publisher();
    const out = await changeBotAvatar("u", "b", { preset: " sweater " }, db, publish, models);
    assert.deepEqual(out, { avatar: "MossFox", applied: "Sweater", presets: ["Sweater", "Dress"] });
    assert.equal(upsert.mock.callCount(), 1);
    const update = (upsert.mock.calls[0].arguments[0] as { update: Record<string, unknown> }).update;
    assert.equal(update.activePresetId, "p1");
    assert.deepEqual(update.meshVisibility, { Hat: true, Coat: false });
    assert.deepEqual(update.morphOverrides, { "Body::Smile": 0.5 });
    assert.equal(publish.preset.mock.callCount(), 1);
    const evt = publish.preset.mock.calls[0].arguments[0];
    assert.equal(evt._type, "avatar_preset_changed");
    assert.equal(evt.user_id, "u");
    assert.equal(evt.by, "b");
    assert.equal(evt.modelPath, "/models/sample.vrm");
    assert.equal(savePref.mock.callCount() + publish.model.mock.callCount(), 0);
  });

  it("refuses an unknown preset and lists the real ones", async () => {
    const publish = publisher();
    await assert.rejects(changeBotAvatar("u", "b", { preset: "Cape" }, fakeDb(SHOWN).db, publish, models), /Presets: Sweater, Dress/);
    assert.equal(publish.preset.mock.callCount(), 0);
  });

  it("refuses a preset when no avatar is chosen, and an empty change", async () => {
    await assert.rejects(changeBotAvatar("u", "b", { preset: "Sweater" }, fakeDb().db, publisher(), models), /hasn't picked an avatar/);
    await assert.rejects(changeBotAvatar("u", "b", {}, fakeDb().db, publisher(), models), /required/);
  });
});

describe("changing the avatar by name (TASK-4510)", () => {
  it("wears it just for now and saves nothing, matching a name as it is spoken (TASK-4992)", async () => {
    for (const [said, path] of [["moss fox", "/models/sample.vrm"], ["Night-Owl", "/models/owl/owl.vrm"], ["robot (glb)", "/models/robot/robot.glb"]]) {
      const { db, savePref } = fakeDb(SHOWN);
      const publish = publisher();
      const out = await changeBotAvatar("u", "b", { avatar: said }, db, publish, models);
      assert.equal(savePref.mock.callCount(), 0, said);
      assert.deepEqual(publish.model.mock.calls.map((call) => call.arguments), [["u", path, { scope: "now", bot: "b" }]], said);
      assert.equal(out.just_for_now, path === "/models/sample.vrm" ? undefined : true, said);
      assert.equal(publish.preset.mock.callCount(), 0);
    }
  });

  it("saves the default only when asked for it, and leaves a pinned bot in its own (TASK-4992)", async () => {
    const owl = "/models/owl/owl.vrm";
    for (const [pins, told] of [
      [undefined, [["u", owl], ["u", owl, { scope: "now", bot: "b" }]]],
      [{ b: "/models/sample.vrm" }, [["u", owl]]],
    ] as const) {
      const { db, savePref } = fakeDb({ ...SHOWN, pins });
      const publish = publisher();
      const out = await changeBotAvatar("u", "b", { avatar: "night owl", setDefault: true }, db, publish, models);
      assert.equal(savePref.mock.calls[0].arguments[0].update.value, JSON.stringify(owl));
      assert.deepEqual(publish.model.mock.calls.map((call) => call.arguments), told);
      assert.equal(out.just_for_now, undefined);
    }
    await assert.rejects(changeBotAvatar("u", "b", { preset: "Dress", setDefault: true }, fakeDb(SHOWN).db, publisher(), models), /needs avatar/);
  });

  it("puts on a preset of the new avatar in the same change", async () => {
    const { db } = fakeDb({ pref: '"/models/owl/owl.vrm"' });
    const publish = publisher();
    const out = await changeBotAvatar("u", "b", { avatar: "mossfox", preset: "Dress" }, db, publish, models);
    assert.deepEqual([out.avatar, out.applied], ["MossFox", "Dress"]);
    assert.equal(publish.model.mock.callCount() + publish.preset.mock.callCount(), 2);
  });

  it("changes nothing for an unknown or ambiguous avatar, or a preset the new one lacks", async () => {
    for (const [change, error] of [
      [{ avatar: "Dragon" }, /No avatar named "Dragon"\. Avatars: MossFox, Night Owl/],
      [{ avatar: "robot" }, /More than one avatar matches "robot": Robot \(GLB\), Robot \(VRM\)/],
      [{ avatar: "..." }, /No avatar named/],
      [{ avatar: "night owl", preset: "Sweater" }, /No preset named "Sweater"\. Presets: none saved/],
    ] as const) {
      const { db, savePref } = fakeDb(SHOWN);
      const publish = publisher();
      await assert.rejects(changeBotAvatar("u", "b", change, db, publish, models), error);
      assert.equal(savePref.mock.callCount() + publish.model.mock.callCount(), 0);
    }
  });
});

describe("a bot with its own avatar pinned (TASK-4741)", () => {
  const pinned = { pref: '"/models/owl/owl.vrm"', pins: { b: "/models/sample.vrm" } };

  it("lists and dresses the pinned avatar; other bots stay on the default", async () => {
    assert.equal((await listBotPresets("u", "b", fakeDb(pinned).db, models)).avatar, "MossFox");
    assert.equal((await listBotPresets("u", "a", fakeDb(pinned).db, models)).avatar, "Night Owl (VRM)");
    const publish = publisher();
    await changeBotAvatar("u", "b", { preset: "Dress" }, fakeDb(pinned).db, publish, models);
    assert.equal(publish.preset.mock.calls[0].arguments[0].modelPath, "/models/sample.vrm");
  });

  it("wears another avatar just for now: viewers are told, nothing is saved", async () => {
    const { db, savePref } = fakeDb(pinned);
    const publish = publisher();
    const out = await changeBotAvatar("u", "b", { avatar: "Robot (VRM)" }, db, publish, models);
    assert.equal(out.just_for_now, true);
    assert.equal(savePref.mock.callCount(), 0);
    assert.deepEqual(publish.model.mock.calls[0].arguments, ["u", "/models/robot/robot.vrm", { scope: "now", bot: "b" }]);
  });

  it("falls back to the default when the pinned avatar is gone", async () => {
    const { db } = fakeDb({ ...pinned, pins: { b: "/models/gone.vrm" } });
    assert.equal((await listBotPresets("u", "b", db, models)).avatar, "Night Owl (VRM)");
  });
});

describe("keeping an avatar, or one sent in chat (TASK-5113)", () => {
  const owl = "/models/owl/owl.vrm";
  const upload = { asset: "ma_1", filename: "owl.vrm" };
  const adds = (added: boolean) => async () => ({ model: { name: "Night Owl (VRM)", path: owl }, added });

  it("keeps it for this bot alone: its pin is saved, the default isn't, and open views change", async () => {
    for (const [change, says] of [[{ avatar: "night owl", keep: true }, {}], [{ upload, keep: true }, { added: true }]] as const) {
      const { db, savePref, savePin } = fakeDb({ ...SHOWN, pins: { b: "/models/sample.vrm" } });
      const publish = publisher();
      const out = await changeBotAvatar("u", "b", change, db, publish, models, adds(true));
      assert.deepEqual(out, { avatar: "Night Owl (VRM)", ...says, kept: true, presets: [] });
      assert.equal(savePref.mock.callCount(), 0);
      assert.deepEqual(savePin.mock.calls.map((call) => call.arguments.slice(1, 4)), [["u", "avatar-bot-pins", JSON.stringify({ b: owl })]]);
      assert.deepEqual(publish.model.mock.calls.map((call) => call.arguments), [
        ["u", owl, { scope: "pin", bot: "b" }], ["u", owl, { scope: "now", bot: "b" }],
      ]);
    }
  });

  it("wears a sent one just for now unless asked to keep it", async () => {
    const { db, savePin } = fakeDb(SHOWN);
    const out = await changeBotAvatar("u", "b", { upload }, db, publisher(), models, adds(false));
    assert.deepEqual(out, { avatar: "Night Owl (VRM)", already_here: true, just_for_now: true, presets: [] });
    assert.equal(savePin.mock.callCount(), 0);
  });

  it("changes nothing for a file that isn't a VRM or a request it can't follow", async () => {
    const refuse = async () => { throw new AvatarFileError("That file isn't a VRM avatar."); };
    for (const [change, error] of [
      [{ upload, keep: true }, /isn't a VRM avatar/],
      [{ upload, avatar: "MossFox" }, /on its own/],
      [{ preset: "Dress", keep: true }, /needs avatar/],
    ] as const) {
      const { db, savePin } = fakeDb(SHOWN);
      const publish = publisher();
      await assert.rejects(changeBotAvatar("u", "b", change, db, publish, models, refuse),
        (err) => err instanceof AvatarPresetError && err.status === 400 && error.test(err.message));
      assert.equal(savePin.mock.callCount() + publish.model.mock.callCount(), 0);
    }
  });
});
