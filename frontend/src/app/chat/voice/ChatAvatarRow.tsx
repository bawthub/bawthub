"use client";

import { UserRound } from "lucide-react";
import { useAvatarPipStore, useAvatarVisibleForBot } from "../../avatar/pip/useAvatarPipStore";

/** Avatar visibility is independent from voice availability. */
export default function ChatAvatarRow({ selectedBot }: { selectedBot: string }) {
  const visible = useAvatarVisibleForBot(selectedBot);
  const toggle = useAvatarPipStore((s) => s.toggleForBot);

  return (
    <div className="flex min-h-11 items-center gap-2 border-t border-white/5 px-3 py-1">
      <UserRound aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-white/75" />
      <span className="flex-1 text-caption text-white/80">Show avatar</span>
      <button
        type="button"
        role="switch"
        aria-checked={visible}
        aria-label="Show avatar"
        onClick={() => toggle(selectedBot)}
        className="relative h-11 w-11 shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
      >
        <span aria-hidden="true" className={`absolute inset-x-0 top-2.5 h-6 rounded-full transition-colors ${
          visible ? "bg-cyan-500/80" : "bg-white/15"
        }`} />
        <span aria-hidden="true" className={`absolute left-1 top-3.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
          visible ? "translate-x-5" : "translate-x-0"
        }`} />
      </button>
    </div>
  );
}
