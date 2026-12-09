"use client";

import { Video } from "lucide-react";
import { warmAvatar } from "../../avatar/live/liveAvatarApi";
import { useLiveAvatarAvailable } from "../../avatar/live/useLiveAvatarAvailable";
import { useLiveAvatarEnabled, useLiveAvatarPrefs } from "../../avatar/live/useLiveAvatarPrefs";

/** Per-bot live photoreal avatar toggle (TASK-2825). Turning it on warms the renderer. */
export default function LiveAvatarRow({ selectedBot }: { selectedBot: string }) {
  const on = useLiveAvatarEnabled(selectedBot);
  const setEnabled = useLiveAvatarPrefs((s) => s.setEnabled);
  const available = useLiveAvatarAvailable();
  const toggle = () => {
    if (!on) warmAvatar();
    setEnabled(selectedBot, !on);
  };

  if (!available) return null;
  return (
    <div className="flex min-h-11 items-center gap-2 border-t border-white/5 px-3 py-1">
      <Video aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-white/75" />
      <span className="flex-1 text-caption text-white/80">Live avatar</span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label="Live avatar"
        onClick={toggle}
        className="relative h-11 w-11 shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
      >
        <span aria-hidden="true" className={`absolute inset-x-0 top-2.5 h-6 rounded-full transition-colors ${
          on ? "bg-cyan-500/80" : "bg-white/15"
        }`} />
        <span aria-hidden="true" className={`absolute left-1 top-3.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
          on ? "translate-x-5" : "translate-x-0"
        }`} />
      </button>
    </div>
  );
}
