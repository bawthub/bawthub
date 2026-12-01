"use client";

import type { PendingHandoff } from "../_lib/localVideoFlow";
import type { MediaGenerationRequest } from "../_lib/mediaApi";

const OPERATION_LABELS: Record<string, string> = {
  "bawthub.stop-moshi-stt": "Stop Moshi speech-to-text",
  "bawthub.stop-moshi-tts": "Stop Moshi text-to-speech",
  "bawthub.start-moshi-stt": "Start Moshi speech-to-text",
  "bawthub.start-moshi-tts": "Start Moshi text-to-speech",
};

/** What will actually render, from the submitted request (server defaults as fallbacks). */
export function renderSummary(request: MediaGenerationRequest): string {
  const seconds = request.duration ?? 5;
  return `${request.resolution || "480p"} · ${request.aspect_ratio || "16:9"} · ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
}

interface Props {
  pending: PendingHandoff;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function HandoffConfirmDialog({ pending, busy, onConfirm, onCancel }: Props) {
  const toVideo = pending.kind === "video";
  const steps = toVideo
    ? ["Pause voice calls", ...pending.offer.operations.map((op) => OPERATION_LABELS[op] ?? op)]
    : ["Unload Wan from the GPU", ...pending.offer.operations.map((op) => OPERATION_LABELS[op] ?? op), "Reopen voice calls"];

  return (
    <section aria-label={toVideo ? "Confirm switch to video" : "Confirm switch to voice"}
      className="rounded-xl border border-amber-200/30 bg-slate-900 p-4 text-reading text-white/90">
      <h2 className="font-semibold">{toVideo ? "Pause voice and generate this video?" : "Switch the GPU back to voice?"}</h2>
      <p className="mt-2 text-white/80">
        {toVideo
          ? "Wan gets the whole GPU. Voice stays off until you switch back from the GPU panel."
          : "Takes a minute or two while Moshi loads."}
      </p>
      <ol className="my-2 list-inside list-decimal break-words text-body text-white/70">
        {steps.map((step) => <li key={step}>{step}</li>)}
      </ol>
      {toVideo && <p className="text-body text-white/70">{renderSummary(pending.request)}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={onConfirm}
          className="min-h-11 rounded-lg bg-cyan-600 px-4 text-white focus-visible:ring-2 focus-visible:ring-cyan-200 disabled:opacity-40">
          {toVideo ? "Confirm switch and render" : "Switch to voice"}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}
          className="min-h-11 rounded-lg border border-white/30 px-4 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40">
          Cancel
        </button>
      </div>
    </section>
  );
}
