import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { emitAppEvent } from "@/lib/appEvents";
import { GESTURE_NAMES, gestureFor } from "./creature/gestureRules";
import { refreshAnimationCatalog } from "./useAnimationCatalog";
import { findMove, movesFor, useBotMoves } from "./useBotMoves";

const win = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const row = (name: string) => ({ name, description: null });
const names = (moves: { name: string }[]) => moves.map((m) => m.name);

test("a VRM body lists its triggers, saved poses and built-in gestures once each", () => {
  const body = { isVrm: true, clips: ["Backflip"], saved: new Set(["My Bow"]) };
  const moves = names(movesFor(body, [row("Head Nod Yes"), row("My Bow"), row("Backflip"), row("Wave")], new Set(["think"])));
  assert.deepEqual(moves.slice(0, 3), ["Head Nod Yes", "My Bow", "Wave"], "nothing here plays Backflip on this body");
  assert.equal(moves.filter((name) => name === "Wave").length, 1);
  assert.ok(moves.includes("Emphasis"));
  assert.ok(!moves.includes("Think"), "a move the user switched off stays off");
  for (const name of Object.values(GESTURE_NAMES)) assert.ok(gestureFor(name), `${name} plays`);
});

test("other bodies list only the clips they have", () => {
  const body = { isVrm: false, clips: ["Wave"], saved: new Set<string>() };
  assert.deepEqual(names(movesFor(body, [row("Wave"), row("Bow")], new Set())), ["Wave"]);
});

test("a move is found whatever its case or punctuation", () => {
  const moves = [row("Head Nod Yes"), row("Wave")];
  assert.equal(findMove(moves, "head_nod-yes"), "Head Nod Yes");
  assert.equal(findMove(moves, "WAVE"), "Wave");
  assert.equal(findMove(moves, "moonwalk"), null);
});

async function open(t: TestContext, view: { busy?: boolean; playing?: string } = {}) {
  const answers: { id: string; body: { bot_id: string; answer: Record<string, unknown> } }[] = [];
  const played: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/avatar/animation-triggers") return Response.json([{ ...row("Head Nod Yes"), enabled: true }]);
    answers.push({ id: String(input).split("/").at(-2)!, body: JSON.parse(String(init?.body)) });
    return Response.json({ ok: true });
  });
  await refreshAnimationCatalog();
  let started!: (name: string, ok: boolean) => void;
  function Probe() {
    const report = useBotMoves({
      bot: "ada", isVrm: true, clips: [], saved: new Set(), busy: view.busy ?? false, playing: view.playing ?? null,
      play: (name) => played.push(name),
    });
    React.useLayoutEffect(() => { started = report; });
    return null;
  }
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  t.after(() => act(async () => root.unmount()));
  const ask = (id: string, name?: string, extra: object = {}) => act(async () => {
    emitAppEvent("app:avatar-animation", { request_id: id, bot_id: "ada", ts: Date.now() / 1000, expires_in: 5, name: name ?? null, ...extra });
  });
  return { answers, played, ask, started: (name: string, ok: boolean) => act(async () => started(name, ok)) };
}

test("a named move plays now and is confirmed only once it starts", async (t) => {
  const { answers, played, ask, started } = await open(t);
  await ask("r1", "wave");
  assert.deepEqual(played, ["Wave"]);
  assert.equal(answers.length, 0, "not confirmed before the avatar moves");
  await started("Wave", true);
  assert.equal(answers[0].id, "r1");
  assert.deepEqual(answers[0].body, { bot_id: "ada", answer: { played: true, name: "Wave" } });
  await started("Wave", true);
  await ask("r1", "wave");
  assert.equal(answers.length, 1, "a later play or a repeated frame answers nothing");
  assert.equal(played.length, 1);
});

test("a move the avatar can't start is reported as failed", async (t) => {
  const { answers, ask, started } = await open(t);
  await ask("r1", "Wave");
  await started("Wave", false);
  assert.deepEqual(answers[0].body.answer, { played: false, reason: "failed", name: "Wave" });
});

test("no name lists the moves, and an unknown one returns them", async (t) => {
  const { answers, played, ask } = await open(t);
  await ask("r1");
  await ask("r2", "moonwalk");
  assert.ok(!("played" in answers[0].body.answer));
  assert.deepEqual(answers[1].body.answer, { played: false, reason: "unknown", ...answers[0].body.answer });
  assert.ok(names(answers[0].body.answer.animations as { name: string }[]).includes("Head Nod Yes"));
  assert.deepEqual(played, []);
});

test("another bot's request and a stale one are left alone", async (t) => {
  const { answers, played, ask } = await open(t);
  await ask("r1", "Wave", { bot_id: "bert" });
  await ask("r2", "Wave", { ts: Date.now() / 1000 - 60 });
  assert.deepEqual([answers, played], [[], []]);
});

test("posing blocks a move", async (t) => {
  const posing = await open(t, { busy: true });
  await posing.ask("r1", "Wave");
  assert.deepEqual([posing.answers[0].body.answer, posing.played], [{ played: false, reason: "busy" }, []]);
});

test("a move already playing counts as played", async (t) => {
  const { answers, played, ask } = await open(t, { playing: "Wave" });
  await ask("r1", "Wave");
  assert.deepEqual([answers[0].body.answer, played], [{ played: true, name: "Wave" }, []]);
});
