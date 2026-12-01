import { Check, Loader2, TriangleAlert } from "lucide-react";

import type { AgentRuntime } from "./api";

/**
 * One line: can the agent bridge take a new agent right now?
 * `lineup` is the starter-lineup path: its plan can skip existing bots or block
 * rows, so the line says "set up your lineup" rather than counting creations.
 */
export function RuntimeStatus({ runtime, lineup = false }: { runtime: AgentRuntime | null; lineup?: boolean }) {
  if (!runtime) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.025] px-4 py-3 text-body text-white/60" aria-live="polite">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />
        Checking the bot service…
      </div>
    );
  }
  if (runtime.ready) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-emerald-300/20 bg-emerald-300/5 px-4 py-3 text-body text-emerald-100/85" aria-live="polite">
        <Check className="h-4 w-4 shrink-0" />
        {lineup ? "Ready to set up your lineup." : "Ready to create your bot."}
      </div>
    );
  }
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-300/20 bg-amber-300/5 px-4 py-3 text-body leading-6 text-amber-100/85">
      <TriangleAlert className="mt-1 h-4 w-4 shrink-0" />
      <span>
        The bot service isn't answering, so {lineup ? "your lineup can't be set up" : "your bot can't be created"} yet. We'll check again in a few seconds.
        <details className="mt-2">
          <summary className="cursor-pointer">Troubleshooting details</summary>
          <span className="block break-words text-amber-100/80">{runtime.backend}: {runtime.detail ?? "No response from the bot service."}</span>
          <span className="block text-amber-100/80">On the host, run <code>./bootstrap.sh verify</code> to check the bot service.</span>
        </details>
      </span>
    </div>
  );
}
