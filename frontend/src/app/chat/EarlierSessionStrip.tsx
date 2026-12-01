import { ArrowLeft, History, X } from "lucide-react";
import { SessionBackLink } from "./threads/SessionBackLink";
import { SessionContextLabel } from "./threads/SessionContextLabel";
import type { useEarlierSession } from "./threads/useEarlierSession";

/** Full-width first row INSIDE the input panel, measured with the composer. */
export function EarlierSessionStrip({ botId, context, onDismiss }: {
  botId: string;
  context: ReturnType<typeof useEarlierSession>["context"];
  onDismiss: () => void;
}) {
  if (!context) return null;
  return <div data-earlier-session={context.sessionId} role="note" aria-label="Earlier session"
    className="@container/session mb-1 flex w-full min-w-0 basis-full items-center gap-2 border-b border-cyan-300/20 pb-1 text-caption text-slate-200">
    <History aria-hidden="true" className="ml-1 h-3.5 w-3.5 shrink-0 text-cyan-200" />
    <span className="shrink-0 font-medium">Earlier<span className="hidden @min-[20rem]/session:inline"> session</span></span>
    <span className="min-w-0 flex-1 truncate text-slate-300" title={context.title ?? `Session ${context.sessionId}`}>
      <SessionContextLabel {...context} />
    </span>
    <SessionBackLink botId={botId} sessionId={context.backSessionId}
      aria-label="Back to previous session" title="Back to the session you came from"
      className="flex min-h-9 shrink-0 items-center gap-1 rounded-md px-2 font-medium text-cyan-100 hover:bg-cyan-300/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
      <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />Back
    </SessionBackLink>
    <button type="button" onClick={onDismiss} aria-label="Dismiss earlier session indicator"
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-300 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
      <X aria-hidden="true" className="h-4 w-4" />
    </button>
  </div>;
}
