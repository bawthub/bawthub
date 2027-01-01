import React from "react";

export function QueuedEditBar({ cancel, unsure }: { cancel: () => void; unsure?: boolean }) {
  return (
    <div role="status" className="mb-1.5 flex min-h-8 items-center gap-2 rounded-xl border border-white/10 bg-slate-900/70 px-2.5 py-1 text-caption text-white/60 backdrop-blur-md">
      {unsure ? "It may already have been sent. Check the chat before sending again." : "Editing queued message"}
      <button type="button" className="ml-auto min-h-9 px-2 text-white/85" title="Cancel changes and queue the original" onClick={cancel}>Cancel</button>
    </div>
  );
}
