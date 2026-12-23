"use client";

import { useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import { VoiceCloningGuide } from "./VoiceCloningGuide";
import { useVoiceCloning } from "./useVoiceCloning";
import { VOICE_CLONING_ANCHOR } from "./cloningApi";
import { DefaultVoicePicker } from "./DefaultVoicePicker";


/** TASK-2664: the voice-cloning guide with its live status, for Setup and Settings → Voice. */
export function VoiceCloningPanel({ variant }: { variant: "setup" | "settings" }) {
  const cloning = useVoiceCloning();
  const { status } = cloning;
  if (variant === "settings") return <CloningPanelBody variant={variant} {...cloning} />;
  // TASK-3564: the default voice doesn't depend on cloning, so Setup always
  // offers it, and it stays put while a token change restarts Pocket.
  const pocketSettling = !!status && (status.restarting || status.download.state === "restarting" || status.cloning_available);
  return (
    <div className="space-y-6">
      <DefaultVoicePicker pocketSettling={pocketSettling} />
      <div className="space-y-3 border-t border-white/10 pt-5">
        <h3 className="font-medium text-white/85">Voice cloning (optional)</h3>
        <CloningPanelBody variant={variant} {...cloning} />
      </div>
    </div>
  );
}

function CloningPanelBody({ variant, status, error, reload }: { variant: "setup" | "settings" } & ReturnType<typeof useVoiceCloning>) {
  if (error && !status) return <p role="alert" className="text-body text-rose-200">Voice cloning status couldn&apos;t be read. {error}</p>;
  if (!status) return <p className="flex items-center gap-2 text-body text-white/60"><Loader2 className="h-4 w-4 animate-spin" /> Checking voice cloning…</p>;
  // Saving or removing a token restarts Pocket; it briefly reads as not installed.
  if (status.restarting || status.download.state === "restarting") {
    return <p role="status" className="flex items-center gap-2 text-body text-white/70"><Loader2 className="h-4 w-4 animate-spin" /> Restarting voice… This can take a minute or two.</p>;
  }
  if (!status.pocket_installed) {
    return <p className="text-body text-white/65">Voice cloning needs the Pocket voice engine, which isn&apos;t installed on this computer.</p>;
  }
  return (
    <div className="space-y-4">
      <VoiceCloningGuide status={status} onChanged={reload} variant={variant} />
      {variant === "setup" && !status.token_present && !status.cloning_available && (
        <p className="rounded-lg border border-white/10 bg-black/20 p-3 text-body text-white/70">
          <strong className="text-white/85">Skipping</strong> keeps the voice you picked above; you just can&apos;t copy a voice from a recording.
          You can turn cloning on later in Settings → Voices.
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
