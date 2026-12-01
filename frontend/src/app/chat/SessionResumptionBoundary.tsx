import { History } from "lucide-react";
import type { Message } from "./messageTypes";
import { useChatPaneBot } from "./chatPaneBot";
import { SessionBackLink } from "./threads/SessionBackLink";
import { SessionContextLabel } from "./threads/SessionContextLabel";

/** Lives in the prompt's measured row so paging/streaming keep one stable anchor. */
export function SessionResumptionBoundary({ message }: { message: Message }) {
  const botId = useChatPaneBot();
  const receipt = message.role === "user" && message.id ? message.sessionResumption : null;
  if (!receipt) return null;
  const label = <SessionContextLabel {...receipt} />;
  return (
    <div data-session-resumption={message.id} role="note" aria-label="Earlier session resumed"
      className="my-3 flex w-full min-w-0 items-center gap-3 text-body text-slate-200">
      <span aria-hidden="true" className="h-px min-w-2 flex-1 bg-cyan-300/25" />
      <div className="min-w-0 max-w-full text-center leading-relaxed [overflow-wrap:anywhere]">
        <p className="font-medium"><History aria-hidden="true" className="mr-1.5 inline h-4 w-4" />Resumed earlier session</p>
        <p className="text-slate-300">
          {botId ? <SessionBackLink botId={botId} sessionId={receipt.previousSessionId}
            aria-label="Back to previous session"
            className="inline-flex min-h-8 items-center rounded px-1 underline decoration-cyan-300/40 underline-offset-4 hover:text-cyan-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300">
            <span>{label} · Back</span>
          </SessionBackLink> : label}
        </p>
      </div>
      <span aria-hidden="true" className="h-px min-w-2 flex-1 bg-cyan-300/25" />
    </div>
  );
}
