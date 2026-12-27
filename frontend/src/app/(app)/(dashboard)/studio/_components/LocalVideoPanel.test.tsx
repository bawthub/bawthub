import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import LocalVideoPanel, { localVideoNeedsAttention } from "./LocalVideoPanel";
import type { LocalVideoGpuStatus, LocalVideoModel } from "../_lib/mediaApi";

const model = {
  installed: true, installing: false, active: false, worker_ready: true, error: null,
  size_bytes: 20e9, expected_download_bytes: 20e9, cache_path: "/models/wan",
} as unknown as LocalVideoModel;
const gpu = {
  owner: "video", phase: "idle", generation: 3, pending_actions: [], next_action: 0,
  gpu: { ready: true, free_mib: 20480, total_mib: 24576 }, calibration: null, model: { active: false },
} as unknown as LocalVideoGpuStatus;
const action = { run: () => {}, pending: false, error: null };
const props = { model, modelError: null, gpu, gpuError: null, busy: false, onRestore: () => {}, install: action, remove: action };

test("healthy local video collapses to a one-line summary", () => {
  const html = renderToStaticMarkup(<LocalVideoPanel {...props} />);
  assert.match(html, />Video \(Wan\) · 20\.0 GiB free</);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /Delete weights/);
});

test("states that need action stay expanded", () => {
  assert.equal(localVideoNeedsAttention(props), false);
  assert.equal(localVideoNeedsAttention({ ...props, gpu: { ...gpu, phase: "recovery_required" } }), true);
  assert.equal(localVideoNeedsAttention({ ...props, gpu: { ...gpu, phase: "draining" } }), true);
  const unresolved = { ...gpu, owner: "voice" as const, active_video_jobs: 1, video_claims: ["job-1"] };
  assert.equal(localVideoNeedsAttention({ ...props, gpu: unresolved }), true);
  assert.match(renderToStaticMarkup(<LocalVideoPanel {...props} gpu={unresolved} />), /Claims to inspect: job-1/);
  const draining = renderToStaticMarkup(<LocalVideoPanel {...props} gpu={{ ...gpu, phase: "draining", pending_target: "voice", active_video_jobs: 2 }} />);
  assert.match(draining, /Waiting for 2 video render\(s\) to finish/);
  assert.doesNotMatch(draining, /Switch back to voice/);
  assert.equal(localVideoNeedsAttention({ ...props, model: { ...model, installed: false } }), true);
  assert.equal(localVideoNeedsAttention({ ...props, gpuError: new Error("down") }), true);
  const html = renderToStaticMarkup(<LocalVideoPanel {...props} model={{ ...model, installed: false, size_bytes: 0 }} />);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /Install model/);
});

test("the voice-pause warning only shows while voice owns the GPU", () => {
  const expanded = { ...props, gpu: { ...gpu, phase: "transitioning" as const } };
  assert.doesNotMatch(renderToStaticMarkup(<LocalVideoPanel {...expanded} />), /Submitting pauses voice/);
  const voice = { ...props, model: { ...model, installed: false }, gpu: { ...gpu, owner: "voice" as const } };
  assert.match(renderToStaticMarkup(<LocalVideoPanel {...voice} />), /Submitting pauses voice/);
});

test("without install and remove the state still shows, with nothing to press", () => {
  const missing = { ...props, install: undefined, remove: undefined, model: { ...model, installed: false } };
  const html = renderToStaticMarkup(<LocalVideoPanel {...missing} />);
  assert.match(html, /Not installed/);
  assert.doesNotMatch(html, /Install model|Resume download|Delete weights/);
});
