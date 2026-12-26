import { Loader2 } from "lucide-react";

import type { AgentRuntime } from "./api";
import { Notice } from "@/lib/ui/Notice";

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
      <Notice tone="success">{lineup ? "Ready to set up your lineup." : "Ready to create your bot."}</Notice>
    );
  }
  return (
    <Notice tone="warning" live>
        The bot service isn't answering, so {lineup ? "your lineup can't be set up" : "your bot can't be created"} yet. We'll check again in a few seconds.
        <details className="mt-2">
          <summary className="cursor-pointer">Troubleshooting details</summary>
          <span className="block break-words text-amber-100/80">{runtime.backend}: {runtime.detail ?? "No response from the bot service."}</span>
          <span className="block text-amber-100/80">On the host, run <code>./bootstrap.sh verify</code> to check the bot service.</span>
        </details>
      </Notice>
  );
}
