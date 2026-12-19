"use client";

import { useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import { VoiceCloningGuide } from "./VoiceCloningGuide";
import { useVoiceCloning } from "./useVoiceCloning";
import { VOICE_CLONING_ANCHOR } from "./cloningApi";
import { DefaultVoicePicker } from "./DefaultVoicePicker";


/** TASK-2664: the voice-cloning guide with its live status, for Setup and Settings → Voice. */
export function VoiceCloningPanel({ variant }: { variant: "setup" | "settings" }) {
  const { status, error, reload } = useVoiceCloning();

  if (error && !status) return <p role="alert" className="text-body text-rose-200">Voice cloning status couldn&apos;t be read. {error}</p>;
  if (!status) return <p className="flex items-center gap-2 text-body text-white/60"><Loader2 className="h-4 w-4 animate-spin" /> Checking voice cloning…</p>;
  // Saving or removing a token restarts Pocket; it briefly reads as not installed.
  if (status.restarting || status.download.state === "restarting") {
    return <p role="status" className="flex items-center gap-2 text-body text-white/70"><Loader2 className="h-4 w-4 animate-spin" /> Restarting voice… This can take a minute or two.</p>;
  }
  if (!status.pocket_installed) {
    return <p className="text-body text-white/65">Voice isn&apos;t installed on this computer, so there&apos;s nothing to set up here. Choose Next.</p>;
  }
  return (
    <div className="space-y-4">
      <VoiceCloningGuide status={status} onChanged={reload} variant={variant}
        voicePicker={variant === "setup" ? <DefaultVoicePicker /> : undefined} />
      {variant === "setup" && !status.token_present && !status.cloning_available && (
        <p className="rounded-lg border border-white/10 bg-black/20 p-3 text-body text-white/70">
          <strong className="text-white/85">Skipping</strong> leaves Pocket with its built-in voices only: no BawtHub voices, and you won&apos;t be able to copy a voice from a recording.
          You can turn cloning on later in Settings → Voice.
        </p>
      )}
    </div>
  );
}

/** Settings → Voice: the same guide as its own section, linkable by anchor. */
export function VoiceCloningSection() {
  const ref = useRef<HTMLElement | null>(null);
  // Arriving from Add voice's "Turn on voice cloning" link: bring it into view.
  useEffect(() => {
    if (window.location.hash === `#${VOICE_CLONING_ANCHOR}`) ref.current?.scrollIntoView({ block: "start" });
  }, []);
  return (
    <section ref={ref} id={VOICE_CLONING_ANCHOR} className="scroll-mt-20 space-y-3 rounded-xl border border-white/10 bg-black/25 p-4 sm:p-5">
      <h2 className="text-lg font-semibold text-white/90">Voice cloning</h2>
      <VoiceCloningPanel variant="settings" />
    </section>
  );
}
