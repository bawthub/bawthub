import assert from "node:assert/strict";
import { test } from "node:test";
import { attachLive2DEmotes, buildLive2DEmotes, EXPRESSION_HOLD_MS, type EmoteModel } from "./live2dEmotes";
import { useAvatarStore } from "../../useAvatarStore";

test("named expressions and one non-idle motion group become describable emotes", () => {
  const emotes = buildLive2DEmotes({
    motions: { Idle: [{}], TapBody: [{}, {}, {}], Flick: [{}] },
    expressions: [{ Name: "Angry" }, { Name: "f01" }, { Name: "Blushing" }, { Name: "Smile" }, { Name: "Normal" }, { Name: "exp_03" }],
  });
  assert.deepEqual(emotes.map((e) => [e.name, e.kind, e.target]), [
    ["angry", "expression", "Angry"],
    ["blushing", "expression", "Blushing"],
    ["smile", "expression", "Smile"],
    ["gesture", "motion", "TapBody"],
  ]);
  assert.equal(emotes.find((e) => e.kind === "motion")?.count, 3);
  assert.ok(emotes.every((e) => e.description.length > 20));
});

test("the viewer emotionMap names opaque expressions; out-of-range indices are dropped", () => {
  const emotes = buildLive2DEmotes(
    { motions: { Idle: [{}] }, expressions: [{ Name: "F01" }, { Name: "F02" }, { Name: "F03" }, { Name: "Sad" }] },
    "Idle",
    { neutral: 0, joy: 1, anger: 2, sadness: 3, smirk: 9 },
  );
  assert.deepEqual(emotes.map((e) => [e.name, e.target]), [["smile", 1], ["angry", 2], ["sad", 3]]);
});

test("VTube export expressions registered from their file names are describable", () => {
  const names = ["Amazed", "Angry", "Cry", "Customise", "Love", "Nervous", "Sleepy"].map((Name) => ({ Name }));
  assert.deepEqual(buildLive2DEmotes({ motions: { Idle: [{}] }, expressions: names }).map((e) => e.name),
    ["surprised", "angry", "sad", "love", "nervous", "sleepy"]);
});

test("models with only an idle loop or opaque expressions offer nothing", () => {
  assert.deepEqual(buildLive2DEmotes({ motions: { Idle: [{}] }, expressions: [] }), []);
  assert.deepEqual(buildLive2DEmotes({ motions: { idle: [{}], "": [{}] }, expressions: [{ Name: "F01" }, { Name: "exp_01" }] }), []);
  assert.deepEqual(buildLive2DEmotes({}), []);
});

/**
 * Mirrors pixi-live2d-display's ExpressionManager: setExpression refuses the
 * current index, and resetExpression applies the default without clearing
 * currentExpression. Only applied expressions are recorded.
 */
function fakeModel(defs: { motions?: Record<string, unknown[]>; expressions?: { Name: string }[] }) {
  const calls: unknown[][] = [];
  const definitions = defs.expressions ?? [];
  const expressions = definitions.map((d) => ({ name: d.Name }));
  const defaultExpression = { name: "default" };
  const em = {
    definitions,
    defaultExpression,
    currentExpression: defaultExpression as { name: string },
    resetExpression: () => { calls.push(["reset"]); },
    setExpression(id: number | string | undefined) {
      const index = typeof id === "number" ? id : definitions.findIndex((d) => d.Name === id);
      if (index < 0 || index === expressions.indexOf(em.currentExpression)) return false;
      em.currentExpression = expressions[index];
      calls.push(["expression", id]);
      return true;
    },
  };
  const model: EmoteModel = {
    expression: (id) => em.setExpression(id),
    motion: (group, index, priority) => { calls.push(["motion", group, index, priority]); },
    internalModel: { motionManager: { definitions: defs.motions, expressionManager: em } },
  };
  return { model, calls };
}

/** The consumed pick is cleared on a microtask, after every subscriber saw it. */
const flush = () => Promise.resolve();

test("a pick in the model's catalog plays once, is consumed, and the expression resets", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { model, calls } = fakeModel({ motions: { Idle: [{}], TapBody: [{}] }, expressions: [{ Name: "Sad" }] });
  const detach = attachLive2DEmotes(model);
  try {
    useAvatarStore.getState().triggerAnimation("sad");
    assert.deepEqual(calls, [["expression", "Sad"]]);
    await flush();
    assert.equal(useAvatarStore.getState().pendingAnimation, null);
    t.mock.timers.tick(EXPRESSION_HOLD_MS);
    assert.deepEqual(calls.at(-1), ["reset"]);

    // The same pick on a later reply replays after the reset.
    useAvatarStore.getState().triggerAnimation("sad");
    assert.deepEqual(calls.at(-1), ["expression", "Sad"]);
    await flush();
    t.mock.timers.tick(EXPRESSION_HOLD_MS);

    useAvatarStore.getState().triggerAnimation("gesture");
    assert.deepEqual(calls.at(-1), ["motion", "TapBody", 0, 3]);
    await flush();

    // Not ours (a 3D clip name): left for the 3D viewer, nothing plays.
    const before = calls.length;
    useAvatarStore.getState().triggerAnimation("Angry Gesture");
    assert.equal(calls.length, before);
    assert.equal(useAvatarStore.getState().pendingAnimation, "Angry Gesture");
  } finally {
    detach();
    useAvatarStore.getState().clearPendingAnimation();
  }
  useAvatarStore.getState().triggerAnimation("sad");
  assert.equal(calls.filter((c) => c[0] === "expression").length, 2, "detached model must not react");
  useAvatarStore.getState().clearPendingAnimation();
});

test("every mounted model with the emote plays the same pick (voice stage and PIP)", async () => {
  const stage = fakeModel({ expressions: [{ Name: "Sad" }] });
  const pip = fakeModel({ expressions: [{ Name: "Crying" }] });
  const detachStage = attachLive2DEmotes(stage.model);
  const detachPip = attachLive2DEmotes(pip.model);
  try {
    useAvatarStore.getState().triggerAnimation("sad");
    assert.deepEqual(stage.calls, [["expression", "Sad"]]);
    assert.deepEqual(pip.calls, [["expression", "Crying"]]);
    await flush();
    assert.equal(useAvatarStore.getState().pendingAnimation, null);
  } finally {
    detachStage();
    detachPip();
    useAvatarStore.getState().clearPendingAnimation();
  }
});
