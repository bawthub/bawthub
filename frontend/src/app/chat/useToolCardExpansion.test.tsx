import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { useToolCardExpansion } from "./useToolCardExpansion";
import { PENDING_TOOL_PREVIEW_DELAY_MS as DELAY } from "./useDelayedToolPreview";
const HOLD = 5000;
import type { ToolActivityCall } from "./activity/agentActivity";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const call: ToolActivityCall = {
  key: "delay", toolUseId: "delay", turnId: "delay", messageId: "delay",
  createdAt: "", index: 0, iteration: 0, name: "Write", arguments: {}, result: null, status: "pending",
};
type Props = Parameters<typeof useToolCardExpansion>[0];
async function mount(initial: Partial<Props> = {}) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let props: Props = { call, density: "minimal", defaultExpanded: false, ...initial };
  let value!: ReturnType<typeof useToolCardExpansion>;
  const paints: { expanded: boolean; hideBody: boolean }[] = [];
  function Fixture() {
    value = useToolCardExpansion(props);
    paints.push({ expanded: value.expanded, hideBody: value.hideBody });
    return null;
  }
  const render = async (next: Partial<Props> = {}) => {
    props = { ...props, ...next };
    await act(async () => root.render(<Fixture />));
  };
  await render();
  return { render, paints, value: () => value, cleanup: async () => {
    await act(async () => root.unmount());
    host.remove();
  } };
}

for (const density of ["minimal", "preview"] as const) {
  test(`${density}: delay threshold (Min only; Med never promotes), completion cancellation and fresh-call reset`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ui = await mount({ density });
    const quiet = { expanded: false, hideBody: density === "minimal" };
    // Med stays in its preview clamp while running (TASK-2849): no Full promotion.
    const promoted = { expanded: false, hideBody: false };
    const state = () => ({ expanded: ui.value().expanded, hideBody: ui.value().hideBody });
    try {
      assert.deepEqual(state(), quiet);
      await act(async () => t.mock.timers.tick(DELAY - 1));
      assert.deepEqual(state(), quiet);
      await act(async () => t.mock.timers.tick(1));
      assert.deepEqual(state(), promoted);
      assert.equal(ui.value().ownsRow, density === "minimal");
      assert.equal(ui.value().autoPreview, density === "minimal");
      const nextCall = { ...call, toolUseId: "next", key: "next" };
      await ui.render({ call: nextCall });
      assert.deepEqual(state(), quiet, "a new call cannot inherit readiness");
      await act(async () => t.mock.timers.tick(DELAY - 1));
      const start = ui.paints.length;
      await ui.render({ call: { ...nextCall, status: "completed" } });
      assert.deepEqual(state(), quiet);
      await act(async () => t.mock.timers.tick(DELAY * 2));
      assert.deepEqual(state(), quiet);
      assert.ok(ui.paints.slice(start).every(paint => paint.expanded === quiet.expanded && paint.hideBody === quiet.hideBody));
    } finally { await ui.cleanup(); }
  });

  test(`${density}: explicit open/collapse wins before and after the timer`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ui = await mount({ density });
    try {
      await act(async () => ui.value().setExpanded(true));
      assert.equal(ui.value().expanded, true);
      await act(async () => t.mock.timers.tick(DELAY * 2));
      await ui.render({ call: { ...call, status: "completed" } });
      assert.equal(ui.value().expanded, true);
      await act(async () => ui.value().setExpanded(false));
      await ui.render({ call });
      await act(async () => t.mock.timers.tick(DELAY * 2));
      assert.equal(ui.value().expanded, false);
      assert.equal(ui.value().hideBody, true);
    } finally { await ui.cleanup(); }
  });
}

test("changing Min/Med restarts the running delay without stale readiness", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    await act(async () => t.mock.timers.tick(DELAY));
    assert.equal(ui.value().hideBody, false);
    await ui.render({ density: "preview" });
    assert.equal(ui.value().expanded, false);
    await act(async () => t.mock.timers.tick(DELAY * 2));
    assert.equal(ui.value().expanded, false);
    assert.equal(ui.value().autoPreview, false);
    await ui.render({ density: "minimal" });
    assert.equal(ui.value().hideBody, true);
    await act(async () => t.mock.timers.tick(DELAY));
    assert.equal(ui.value().hideBody, false);
  } finally { await ui.cleanup(); }
});

test("Full, approvals, containers and fast failures keep immediate visibility", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const props of [
    { density: "expanded" as const }, { mustStayOpen: true }, { isContainer: true },
    { density: "preview" as const, call: { ...call, status: "completed" as const, error: true } },
  ]) {
    const ui = await mount(props);
    try { assert.equal(ui.value().expanded, true); }
    finally { await ui.cleanup(); }
  }
});

test("Min: a preview opened while running stays open after completion until the reader collapses it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    await act(async () => t.mock.timers.tick(DELAY));
    assert.equal(ui.value().hideBody, false);
    await ui.render({ call: { ...call, status: "completed", result: "ok" } });
    assert.equal(ui.value().hideBody, false, "result stays visible");
    await act(async () => t.mock.timers.tick(HOLD * 10));
    assert.equal(ui.value().hideBody, false, "no timed collapse");
    await act(async () => ui.value().setExpanded(false));
    assert.equal(ui.value().expanded, false, "reader can collapse it");
  } finally { await ui.cleanup(); }
});

test("Min: a fast call that never previewed stays collapsed on completion", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    await act(async () => t.mock.timers.tick(DELAY - 1));
    const start = ui.paints.length;
    await ui.render({ call: { ...call, status: "completed" } });
    await act(async () => t.mock.timers.tick(HOLD * 2));
    assert.ok(ui.paints.slice(start).every(paint => paint.hideBody), "never opens");
  } finally { await ui.cleanup(); }
});

test("Min: reader interaction during the hold keeps the preview open", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount();
  try {
    await act(async () => t.mock.timers.tick(DELAY));
    await ui.render({ call: { ...call, status: "completed" } });
    await act(async () => t.mock.timers.tick(HOLD / 2));
    await act(async () => ui.value().pinPreview());
    await act(async () => t.mock.timers.tick(HOLD * 2));
    assert.equal(ui.value().hideBody, false);
    await act(async () => ui.value().setExpanded(true));
    assert.equal(ui.value().expanded, true, "explicit expand still works");
  } finally { await ui.cleanup(); }
});

const states = (ui: Awaited<ReturnType<typeof mount>>) => ({ hideBody: ui.value().hideBody, autoPreview: ui.value().autoPreview });

const writing = { ...call, execTracked: true, argsSeq: 1 };
const queued = { ...writing, argsSeq: undefined };
const running = { ...queued, executingAt: "2026-01-01T00:00:00.000Z" };
const finished = { ...running, status: "completed" as const, result: "ok" };

for (const run of ["fast", "slow"] as const) {
  test(`Min: a long draft opens the card without a gap; a ${run} run ${run === "fast" ? "folds it" : "keeps it open"}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ui = await mount({ call: writing });
    try {
      await act(async () => t.mock.timers.tick(DELAY - 1));
      assert.ok(ui.paints.every(paint => paint.hideBody), "closed for the first second of writing");
      await act(async () => t.mock.timers.tick(1));
      assert.deepEqual(states(ui), { hideBody: false, autoPreview: true });
      assert.equal(ui.value().draftPreview, true);
      const opened = ui.paints.length;
      await ui.render({ call: { ...writing, argsSeq: 40 } });
      await ui.render({ call: queued });
      await act(async () => t.mock.timers.tick(DELAY * 5));
      await ui.render({ call: running });
      await act(async () => t.mock.timers.tick(DELAY - 1));
      assert.equal(ui.value().draftPreview, true);
      if (run === "slow") {
        await act(async () => t.mock.timers.tick(1));
        assert.equal(ui.value().draftPreview, false, "the running view takes over");
      }
      assert.ok(ui.paints.slice(opened).every(paint => !paint.hideBody), "never closes and reopens");
      await ui.render({ call: finished });
      await act(async () => t.mock.timers.tick(HOLD));
      assert.equal(ui.value().hideBody, run === "fast");
    } finally { await ui.cleanup(); }
  });
}

test("Min: a short draft with a fast run never opens", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount({ call: writing });
  try {
    await act(async () => t.mock.timers.tick(DELAY - 1));
    await ui.render({ call: queued });
    await act(async () => t.mock.timers.tick(DELAY * 5));
    await ui.render({ call: running });
    await act(async () => t.mock.timers.tick(DELAY - 1));
    await ui.render({ call: finished });
    await act(async () => t.mock.timers.tick(DELAY * 5));
    assert.ok(ui.paints.every(paint => paint.hideBody));
  } finally { await ui.cleanup(); }
});

for (const touch of ["pinPreview", "setExpanded"] as const) {
  test(`Min: a draft the reader touched (${touch}) stays open after a fast run`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ui = await mount({ call: writing });
    try {
      await act(async () => t.mock.timers.tick(DELAY));
      await act(async () => touch === "pinPreview" ? ui.value().pinPreview() : ui.value().setExpanded(true));
      await ui.render({ call: running });
      await ui.render({ call: finished });
      assert.equal(ui.value().hideBody, false);
    } finally { await ui.cleanup(); }
  });
}

test("Min: a draft stopped midway folds, and opensWhileWriting=false never opens", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount({ call: writing });
  const send = await mount({ call: writing, opensWhileWriting: false });
  try {
    await act(async () => t.mock.timers.tick(DELAY * 5));
    assert.equal(ui.value().hideBody, false);
    assert.ok(send.paints.every(paint => paint.hideBody));
    await ui.render({ call: { ...writing, status: "interrupted" } });
    assert.equal(ui.value().hideBody, true);
  } finally { await ui.cleanup(); await send.cleanup(); }
});

test("Min: a call that fails after a long draft still opens", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await mount({ call: { ...call, argsSeq: 1 } });
  try {
    await act(async () => t.mock.timers.tick(DELAY * 5));
    await ui.render({ call: { ...call, argsSeq: undefined, status: "completed", error: true } });
    assert.equal(ui.value().hideBody, false);
  } finally { await ui.cleanup(); }
});

test("Med shows the body while the arguments are being written", async () => {
  const ui = await mount({ density: "preview", call: { ...call, argsSeq: 1 } });
  try { assert.equal(ui.value().hideBody, false); }
  finally { await ui.cleanup(); }
});
