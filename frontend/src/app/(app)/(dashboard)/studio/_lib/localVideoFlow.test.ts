import assert from "node:assert/strict";
import test from "node:test";
import { LocalVideoFlow, waitForSwitch } from "./localVideoFlow";
import type { MediaGenerationRequest } from "./mediaApi";

const request: MediaGenerationRequest = { prompt: "a bird", provider: "local-video", media_type: "video", resolution: "480p", aspect_ratio: "16:9", duration: 5 };
function setup(fail = false, { status = {}, createFails = false, resumeFails = false }: { status?: object; createFails?: boolean; resumeFails?: boolean } = {}) {
  const calls: string[] = [];
  const api = {
    localVideoGpu: async () => ({ owner: "voice", phase: "idle", generation: 0, handoff_available: true, ...status }),
    resumeLocalVideo: async () => { calls.push("resume"); if (resumeFails) throw new Error("Voice is not parked under the recorded lease"); return { owner: "video", generation: 42 }; },
    offerVideoHandoff: async () => ({ token: "token", generation: 1, expires_at: 9999999999, operations: ["stop-stt", "stop-tts"], warning: "Pause voice" }),
    confirmVideoHandoff: async () => { calls.push("confirm"); if (fail) throw new Error("uncertain"); return { generation: 3 }; },
    offerVoiceRestore: async () => { calls.push("offer-restore"); return { token: "t", generation: 5, target: "voice", operations: [] }; },
    confirmVoiceRestore: async () => { calls.push("confirm-restore"); return { accepted: true, generation: 6 }; },
    create: async (body: MediaGenerationRequest) => {
      calls.push("create");
      if (createFails) throw new Error("GPU does not belong to video");
      if (!calls.includes("resume")) assert.equal(body.calibration_generation, 3);
      else assert.equal(body.calibration_generation, undefined);
      return { id: "video" };
    },
  } as unknown as ConstructorParameters<typeof LocalVideoFlow>[0];
  return { flow: new LocalVideoFlow(api), calls };
}

test("cancel never confirms or submits", async () => {
  const { flow, calls } = setup();
  await flow.begin(request, "operator");
  assert.ok(flow.pending);
  flow.cancel();
  await flow.approve();
  assert.deepEqual(calls, []);
});

test("one confirmation submits once even with repeated clicks", async () => {
  const { flow, calls } = setup();
  await Promise.all([flow.begin(request, "operator"), flow.begin(request, "operator")]);
  await Promise.all([flow.approve(), flow.approve()]);
  await flow.approve();
  assert.deepEqual(calls, ["confirm", "create"]);
});

test("uncertain confirmation does not submit or replay", async () => {
  const { flow, calls } = setup(true);
  await flow.begin(request, "operator");
  await assert.rejects(flow.approve(), /uncertain/);
  await flow.approve();
  assert.deepEqual(calls, ["confirm"]);
});

test("an image-conditioned portrait request carries through the switch", async () => {
  const { flow, calls } = setup();
  const image = { ...request, aspect_ratio: "9:16", source_image: "data:image/png;base64,AAAA" };
  await flow.begin(image, "operator");
  assert.equal(flow.pending?.kind, "video");
  assert.deepEqual(flow.pending?.kind === "video" && flow.pending.request, image);
  assert.deepEqual(await flow.approve(), { kind: "submitted" });
  assert.deepEqual(calls, ["confirm", "create"]);
});

test("recovery resumes video without touching voice, then submits", async () => {
  const { flow, calls } = setup(false, { status: { phase: "recovery_required", owner: "unknown", last_error: "worker restarted" } });
  assert.deepEqual(await flow.begin(request, "operator"), { kind: "submitted" });
  assert.equal(flow.pending, null);
  assert.deepEqual(calls, ["resume", "create"]);
});

test("recovery that can't resume explains the next step instead of offering a switch", async () => {
  const { flow, calls } = setup(false, { status: { phase: "recovery_required", owner: "unknown" }, resumeFails: true });
  await assert.rejects(flow.begin(request, "operator"), /recorded lease.*Restore voice/);
  assert.equal(flow.pending, null);
  assert.deepEqual(calls, ["resume"]);
});

test("restore needs its own confirmation and runs once", async () => {
  const { flow, calls } = setup(false, { status: { owner: "video" } });
  await flow.beginRestore("operator");
  assert.equal(flow.pending?.kind, "voice");
  const [first, second] = await Promise.all([flow.approve(), flow.approve()]);
  assert.deepEqual([first, second], [{ kind: "restoring" }, undefined]);
  assert.deepEqual(calls, ["offer-restore", "confirm-restore"]);
});

test("a failed submit after a successful switch says the GPU switched", async () => {
  const { flow, calls } = setup(false, { createFails: true });
  await flow.begin(request, "operator");
  await assert.rejects(flow.approve(), /switched to video.*Submit the prompt again/);
  assert.deepEqual(calls, ["confirm", "create"]);
});

test("cancelled and replaced voice offers keep the original calibration grant", async () => {
  let generation = 4;
  const calls: number[] = [];
  const api = {
    localVideoGpu: async () => ({ owner: "video_calibration", phase: "offered", generation,
      calibration_generation: 3, handoff_available: true }),
    offerVoiceRestore: async () => ({ token: "restore", generation: ++generation }),
    create: async (body: MediaGenerationRequest) => { calls.push(body.calibration_generation ?? -1); return { id: "job" }; },
  } as unknown as ConstructorParameters<typeof LocalVideoFlow>[0];
  const flow = new LocalVideoFlow(api);
  await flow.beginRestore("operator");
  flow.cancel();
  await flow.beginRestore("operator");
  flow.cancel();
  assert.deepEqual(await flow.begin(request, "operator"), { kind: "submitted" });
  assert.deepEqual(calls, [3]);
  assert.equal(generation, 6);
});

test("forward confirmation keeps its grant if a reverse offer arrives before submission", async () => {
  let owner = "voice";
  let generation = 0;
  let reservation: number | null = null;
  const created: number[] = [];
  const api = {
    localVideoGpu: async () => ({ owner, phase: owner === "voice" ? "idle" : "offered",
      generation, calibration_generation: reservation, handoff_available: true }),
    offerVideoHandoff: async () => ({ token: "forward", generation: 1 }),
    confirmVideoHandoff: async (_user: string, proposed: { token: string; generation: number }) => {
      assert.deepEqual(proposed, { token: "forward", generation: 1 });
      owner = "video_calibration";
      reservation = 3;
      generation = 4; // A concurrent unconfirmed reverse offer bumps only the state generation.
      return { generation: 3 };
    },
    create: async (body: MediaGenerationRequest) => { created.push(body.calibration_generation ?? -1); return { id: "job" }; },
  } as unknown as ConstructorParameters<typeof LocalVideoFlow>[0];
  const flow = new LocalVideoFlow(api);
  await flow.begin(request, "operator");
  assert.deepEqual(await flow.approve(), { kind: "submitted" });
  assert.deepEqual(await flow.begin(request, "operator"), { kind: "submitted" });
  assert.deepEqual(created, [3, 3]);
});

test("missing reservation refuses calibration instead of guessing from offer generation", async () => {
  const { flow, calls } = setup(false, { status: { owner: "video_calibration", phase: "offered", generation: 5 } });
  await assert.rejects(flow.begin(request, "operator"), /reservation is unavailable/);
  assert.deepEqual(calls, []);
});

test("asleep TTS or a TTS sleep/wake explains instead of offering a switch the server refuses", async () => {
  for (const status of [{ owner: "asleep" }, { phase: "tts_waking" }, { owner: "asleep", phase: "tts_waking" }]) {
    const { flow, calls } = setup(false, { status });
    await assert.rejects(flow.begin(request, "operator"), /Moshi text-to-speech is/);
    assert.equal(flow.pending, null);
    assert.deepEqual(calls, []);
  }
});

test("waitForSwitch reports drain and transition before settling", async () => {
  const phases = ["draining", "transitioning", "idle"];
  const seen: string[] = [];
  const final = await waitForSwitch(async () => ({ phase: phases.shift(), owner: "voice" }) as never,
    (status) => seen.push(status.phase), { intervalMs: 1 });
  assert.equal(final.phase, "idle");
  assert.deepEqual(seen, ["draining", "transitioning", "idle"]);
});
