"use client";

import { AlertTriangle, Loader2 } from "lucide-react";
import type { LocalVideoGpuStatus } from "../_lib/mediaApi";

const STEP_LABELS: Record<string, string> = {
  park_voice: "Pausing voice calls",
  stop_moshi_stt: "Stopping Moshi speech-to-text",
  stop_moshi_tts: "Stopping Moshi text-to-speech",
  verify_video_capacity: "Checking the freed GPU memory",
  reset_video_worker: "Unloading Wan from the GPU",
  start_moshi_stt: "Starting Moshi speech-to-text",
  start_moshi_tts: "Starting Moshi text-to-speech",
  verify_voice: "Waiting for Moshi to load",
  unpark_voice: "Reopening voice calls",
};

export const gib = (mib: number) => `${(mib / 1024).toFixed(1)} GiB`;

export function ownerLabel(status: LocalVideoGpuStatus): string {
  if (status.phase === "recovery_required") return "Needs recovery";
  if (status.phase === "draining") return "Waiting for accepted videos…";
  if (status.phase === "transitioning") return status.pending_target === "voice" ? "Switching to voice…" : "Switching to video…";
  if (status.phase === "tts_restarting") return "Voice (Moshi). Restarting text-to-speech…";
  if (status.phase === "tts_sleeping") return "Voice (Moshi). Text-to-speech going to sleep…";
  if (status.phase === "tts_waking") return "Voice (Moshi). Waking text-to-speech…";
  switch (status.owner) {
    case "voice": return "Voice (Moshi)";
    case "asleep": return "Voice (Moshi). Text-to-speech asleep, wakes on next use";
    case "video": return "Video (Wan)";
    case "video_calibration": return "Video (Wan). The next render also measures memory";
    default: return "Not assigned yet";
  }
}

/** "Stopping Moshi speech-to-text · step 2 of 5" while a switch runs, else null. */
export function switchProgressLabel(status: LocalVideoGpuStatus): string | null {
  if (status.phase === "draining") return `Waiting for ${status.active_video_jobs ?? "accepted"} video render(s) to finish before unloading Wan`;
  if (status.phase !== "transitioning") return null;
  const step = status.pending_action ?? status.pending_actions[status.next_action];
  if (!step) return null;
  const n = Math.min(status.next_action + 1, status.pending_actions.length);
  return `${STEP_LABELS[step] ?? step} · step ${n} of ${status.pending_actions.length}`;
}

export function canRestoreVoice(status: LocalVideoGpuStatus): boolean {
  if (status.phase === "transitioning" || status.phase === "draining") return false;
  // Voice already owns the GPU; TTS wakes by itself (TASK-1678).
  if (status.owner === "asleep" || status.phase.startsWith("tts_")) return false;
  if (status.phase === "recovery_required" && (status.model?.active || (status.model?.queued ?? 0) > 0)) return false;
  return status.phase === "recovery_required" || status.owner !== "voice";
}

interface Props {
  status: LocalVideoGpuStatus | undefined;
  error: unknown;
  busy: boolean;
  onRestore: () => void;
}

export default function GpuHandoffPanel({ status, error, busy, onRestore }: Props) {
  if (error) {
    return <p className="mt-1 text-amber-200" role="status">GPU status is unavailable. Don&apos;t assume video has the GPU.</p>;
  }
  if (!status) return <p className="mt-1 text-white/60">Checking GPU state…</p>;

  const { gpu, calibration } = status;
  const recovery = status.phase === "recovery_required";
  const progress = switchProgressLabel(status);
  const restorable = canRestoreVoice(status);

  return (
    <>
      <p className="mt-1">
        <span className="text-white/90">{ownerLabel(status)}</span>
        {gpu.ready && gpu.free_mib != null && gpu.total_mib != null
          ? ` · ${gib(gpu.free_mib)} of ${gib(gpu.total_mib)} free` : " · VRAM unavailable"}
      </p>
      {progress && (
        <p className="mt-1 flex items-center gap-2 text-cyan-100" role="status">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
          {progress}
        </p>
      )}
      {recovery && (
        <p className="mt-2 flex gap-2 text-amber-200" role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span className="break-words">{status.last_error || "The last GPU switch didn't finish."} Video resume only works if the lease, health, calibration and claims can be verified. Restore voice requires fresh consent and reconciled operation receipts; uncertain render claims remain for inspection.</span>
        </p>
      )}
      {(status.model?.active || (status.active_video_jobs ?? 0) > 0) && <p className="mt-1 text-white/70">Accepted videos finish before the voice switch; new video submissions stop after confirmation.</p>}
      {status.owner === "voice" && (status.active_video_jobs ?? 0) > 0 && (
        <p className="mt-1 text-amber-200" role="alert">
          Voice is restored, but {status.active_video_jobs} video claim(s) have uncertain outcomes. Inspect their IDs below before another video handoff; a worker reset does not erase them.
        </p>
      )}
      {calibration && (
        <p className="mt-1 text-white/70">
          Measured peak: {gib(calibration.required_mib - calibration.margin_mib)}
          {calibration.offload_mode ? ` (${calibration.offload_mode} offload)` : ""} + {gib(calibration.margin_mib)} safety margin
          {calibration.supported ? " · fits" : " · doesn't fit this card"}
        </p>
      )}
      {!gpu.ready && <p className="mt-1 text-amber-200" role="status">{gpu.error || "GPU telemetry unavailable"}</p>}
      <p className="mt-1 text-caption text-white/60">
        Local video: 480p · 5 seconds. An attached image becomes the first frame, cropped to the chosen aspect.
        {status.owner === "voice" ? " Submitting pauses voice and hands Wan the whole GPU." : ""}
      </p>
      {restorable && (
        <button type="button" onClick={onRestore} disabled={busy}
          className="mt-2 min-h-11 rounded-lg border border-cyan-300/40 px-3 text-cyan-100 focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-40">
          {recovery ? "Recover: restore voice" : "Switch back to voice"}
        </button>
      )}
      <details className="mt-2 text-caption text-white/60">
        <summary className="cursor-pointer select-none">Technical details</summary>
        <p className="mt-1">Owner {status.owner} · phase {status.phase} · generation {status.generation}</p>
        <p className="mt-1">Wan {status.model?.resident ? "loaded" : "not loaded"} · {status.active_video_jobs ?? "?"} render claims · {status.model?.queued ?? "?"} queued{status.model?.worker_uncertain ? " · worker needs reset" : ""}</p>
        {status.video_claims?.length ? <p className="mt-1 break-all">Claims to inspect: {status.video_claims.join(", ")}</p> : null}
        {status.preflight?.voice && <p className="mt-1">Voice: {status.preflight.voice.active_count} calls · {status.preflight.voice.parked ? "paused" : "open"}</p>}
        {status.last_job_id && <p className="mt-1 break-all">Last ops job: {status.last_job_id}</p>}
        {status.preflight?.issues?.length ? (
          <ul className="mt-1 list-disc space-y-1 pl-5" aria-label="Preflight notes">
            {status.preflight.issues.map((issue) => <li key={issue} className="break-words">{issue}</li>)}
          </ul>
        ) : null}
      </details>
    </>
  );
}
