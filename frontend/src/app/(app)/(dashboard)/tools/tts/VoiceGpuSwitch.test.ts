import assert from "node:assert/strict";
import test from "node:test";
import type { LocalVideoGpuStatus } from "@/app/(app)/(dashboard)/studio/_lib/mediaApi";
import { hasGpuArbiter } from "./VoiceGpuSwitch";

const s = (p: Partial<LocalVideoGpuStatus>) => ({ owner: "unknown", phase: "idle", ...p }) as LocalVideoGpuStatus;

test("the GPU switch shows only where an arbiter exists (TASK-2461)", () => {
  assert.equal(hasGpuArbiter(s({})), false, "no arbiter: unknown owner, idle, no GPU");
  assert.equal(hasGpuArbiter(s({ owner: "video" })), true);
  assert.equal(hasGpuArbiter(s({ owner: "video", handoff_available: false })), false);
});
