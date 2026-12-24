"use client";

import { useState } from "react";
import { keepFullReply } from "./heardReply";

/** The line where the user talked over a spoken reply; the text below it was not
 *  heard, so the bot doesn't remember saying it unless they keep it (TASK-3893). */
export function InterruptedHere({ botId, messageId }: { botId: string; messageId: string }) {
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  return (
    <div data-interrupted-here className="mb-1 flex flex-wrap items-center gap-x-2 text-caption text-white/85">
      <span role={state === "failed" ? "alert" : undefined}>{state === "failed" ? "Couldn't keep it. Try again." : "Interrupted here"}</span>
      <button
        type="button"
        disabled={state === "saving"}
        title="The bot only remembers what you heard. Keep the full reply so it remembers all of it."
        onClick={() => {
          setState("saving");
          keepFullReply(botId, messageId).catch(() => setState("failed"));
        }}
        className="min-h-8 rounded-md border border-white/25 px-2 py-1 text-caption text-white transition-colors hover:border-white/40 hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50 pointer-coarse:min-h-11"
      >
        Keep full reply
      </button>
    </div>
  );
}
