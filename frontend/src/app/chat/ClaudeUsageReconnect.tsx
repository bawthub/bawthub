"use client";

import React, { useState } from "react";
import { CliOauthFlow } from "../providers/ProviderConnections";

/**
 * Inline re-mint trigger for THE Claude credential (TASK-635: one app-owned
 * full-scope bundle feeds bridge inference AND /v1/usage). Shown by the chat
 * usage popover (ContextPill) and the quota surfaces when the claude provider
 * reports stale/unauthorized.
 *
 * The actual login flow (start → open URL → paste code → complete) is the
 * shared `CliOauthFlow` driving the llm-bawt `claude` provider adapter —
 * the same machinery the Models admin provider-account cards use.
 */
export default function ClaudeUsageReconnect({
  onReconnected,
  providerId = "claude",
}: {
  /** Called after a successful reconnect so the parent can force-refresh usage. */
  onReconnected?: () => void;
  /** Which Claude subscription: `claude`, or `claude-N` for a later one (TASK-3033). */
  providerId?: string;
}): React.ReactElement {
  const [state, setState] = useState<"idle" | "flow" | "done">("idle");

  if (state === "done") {
    return (
      <div className="text-caption text-emerald-300/90">
        Usage credential reconnected.
      </div>
    );
  }

  if (state === "flow") {
    return (
      <CliOauthFlow
        providerId={providerId}
        onDone={() => {
          setState("done");
          onReconnected?.();
        }}
        onCancel={() => setState("idle")}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => setState("flow")}
      className="rounded-md border border-amber-400/30 bg-amber-400/10 px-2 py-1 text-caption font-medium text-amber-300 transition-colors hover:bg-amber-400/20"
    >
      Reconnect
    </button>
  );
}
