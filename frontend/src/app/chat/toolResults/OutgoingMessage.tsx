"use client";

import React from "react";
import ToolCopyButton from "../ToolCopyButton";
import { LABEL, TEXT } from "./ResultBodyParts";

const PREVIEW_CHARS = 800;

/** The recorded argument, never a receipt, summary or reconstructed reply. */
export default function OutgoingMessage({ message }: { message: string | undefined }) {
  const [showFull, setShowFull] = React.useState(false);
  const preview = message?.slice(0, PREVIEW_CHARS).split("\n").slice(0, 8).join("\n");
  const long = message !== undefined && preview !== message;
  return (
    <section className="min-w-0 space-y-1 py-1" data-outgoing-message="1">
      <div className="flex min-w-0 items-center gap-2">
        <h4 className={LABEL}>Outgoing message</h4>
        {message !== undefined && <span className="ml-auto" title="Copy full outgoing message">
          <ToolCopyButton text={message} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-white/65 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300" />
        </span>}
      </div>
      {message === undefined
        ? <p className={`${TEXT} text-white/60`}>Message argument unavailable; inspect Request.</p>
        : message === "" ? <p className={`${TEXT} text-white/60`}>Empty message</p>
          : <p className={`${TEXT} whitespace-pre-wrap`} data-outgoing-message-text="1">
            {long && !showFull ? preview : message}
          </p>}
      {long && <button type="button" aria-expanded={showFull}
        onClick={(event) => { event.stopPropagation(); setShowFull((v) => !v); }}
        className="inline-flex min-h-11 items-center rounded-md px-2 text-tool text-cyan-200 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-300">
        {showFull ? "Show less message" : `Show full message (${message.length.toLocaleString()} characters)`}
      </button>}
    </section>
  );
}
