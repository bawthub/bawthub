"use client";

import { useEffect, useRef, useState } from "react";
import { Cpu, Loader2 } from "lucide-react";
import { useAppStore } from "@/lib/useAppStore";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { mediaApi, type LocalVideoGpuStatus } from "@/app/(app)/(dashboard)/studio/_lib/mediaApi";
import { LocalVideoFlow, waitForSwitch, type FlowResult, type PendingHandoff } from "@/app/(app)/(dashboard)/studio/_lib/localVideoFlow";
import { canRestoreVoice, ownerLabel, switchProgressLabel } from "@/app/(app)/(dashboard)/studio/_components/GpuHandoffPanel";
import HandoffConfirmDialog from "@/app/(app)/(dashboard)/studio/_components/HandoffConfirmDialog";
/** Whether this install has a GPU arbiter worth showing a switch for. */
export function hasGpuArbiter(status: LocalVideoGpuStatus): boolean {
  if (status.handoff_available === false) return false;
  return status.owner !== "unknown" || status.phase !== "idle" || status.gpu?.ready === true;
}

/**
 * Voice's side of the GPU handoff: when Moshi is down because Studio handed
 * the GPU to Wan, offer the switch back. Same consent flow (offer → confirm)
 * and server-side switch as Studio's GPU panel. Lived on the retired voice
 * page; now on the TTS settings page (TASK-2461).
 */
export default function VoiceGpuSwitch({ onVoiceBack }: { onVoiceBack: () => void }) {
  const selectedUser = useAppStore((s) => s.selectedUser);
  const flow = useRef(new LocalVideoFlow(mediaApi));
  const [status, setStatus] = useState<LocalVideoGpuStatus | null>(null);
  const [pending, setPending] = useState<PendingHandoff | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const follow = async () => {
    const final = await waitForSwitch(mediaApi.localVideoGpu, setStatus);
    if (final.owner === "voice" && final.phase === "idle") onVoiceBack();
    else throw new Error(final.last_error || "Switching back to voice didn't finish.");
  };

  const run = async (step: () => Promise<FlowResult | void>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await step();
      if (result?.kind === "restoring") await follow();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The GPU switch failed.");
    } finally {
      setPending(flow.current.pending);
      setBusy(false);
      mediaApi.localVideoGpu().then(setStatus).catch(() => {});
    }
  };

  useEffect(() => {
    let cancelled = false;
    mediaApi.localVideoGpu()
      .then((s) => {
        if (cancelled) return;
        setStatus(s);
        // A switch to voice is already running (started from Studio): just follow it.
        if ((s.phase === "transitioning" || s.phase === "draining") && s.pending_target === "voice") void run(async () => { await follow(); });
      })
      .catch(() => {}); // No GPU status → nothing to offer; the service list still explains.
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow switches made elsewhere (Studio, another tab) from the gpu topic and app:resync; no polling.
  useLiveRefresh(() => {
    if (!busy) mediaApi.localVideoGpu().then(setStatus).catch(() => {});
  }, { stateTopics: ["gpu"] });

  // Voice owns the GPU; an asleep or waking TTS (TASK-1678) wakes on use, nothing to switch.
  const voiceOwns = status && (status.owner === "voice" || status.owner === "asleep")
    && (status.phase === "idle" || status.phase.startsWith("tts_"));
  if (!status || !hasGpuArbiter(status)) return null;
  if (voiceOwns) return (
    <p className="text-caption text-white/65">{status.owner === "asleep" ? "Voice is asleep and takes the GPU back on its next use." : "GPU in use by voice."}</p>
  );

  const progress = switchProgressLabel(status);
  const rendering = !!status.model?.active;
  const visibleError = error || (status.phase === "recovery_required"
    ? status.last_error || "The last GPU switch didn't finish. Inspect its state before restoring voice."
    : null);

  return (
    <div className="space-y-3 rounded-xl border border-cyan-300/25 bg-cyan-400/[0.06] p-4 text-body">
      <p className="flex items-start gap-2 text-white/85">
        <Cpu className="mt-0.5 h-4 w-4 shrink-0 text-cyan-200" aria-hidden />
        <span>
          Voice is off because the GPU is on <span className="text-white">{ownerLabel(status)}</span>.
          {rendering && " Accepted videos will finish before a confirmed switch to voice."}
        </span>
      </p>
      {progress && (
        <p className="flex items-center gap-2 text-cyan-100" role="status">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
          {progress}
        </p>
      )}
      {visibleError && <p className="break-words text-amber-200" role="alert">{visibleError}</p>}
      {pending ? (
        <HandoffConfirmDialog pending={pending} busy={busy}
          onConfirm={() => void run(() => flow.current.approve())}
          onCancel={() => { flow.current.cancel(); setPending(null); }} />
      ) : canRestoreVoice(status) && (
        <button type="button" disabled={busy}
          onClick={() => void run(() => flow.current.beginRestore(selectedUser))}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-cyan-300/40 font-medium text-cyan-100 hover:bg-cyan-400/10 focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-40">
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          {status.phase === "recovery_required" ? "Recover: restore voice" : "Switch GPU to voice"}
        </button>
      )}
    </div>
  );
}
