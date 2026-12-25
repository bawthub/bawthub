"use client";

import type { SourceKind } from "../_lib/contextModel";

const SHAPE: Record<SourceKind, string> = {
  default: "rounded-full border-[1.5px] border-slate-400",
  global: "rotate-45 rounded-[2px] bg-cyan-300",
  bot: "rounded-[2px] bg-emerald-300",
};

export function sourceLabel(kind: SourceKind, botName = "this bot"): string {
  return kind === "bot" ? `Set for ${botName}` : kind === "global" ? "Set globally" : "Built-in default";
}

/** Where a value comes from: a ring is the built-in default, a diamond is set globally, a square is set on the bot. */
export function ProvenanceMark({ kind, botName, decorative = false }: { kind: SourceKind; botName?: string; decorative?: boolean }) {
  const label = sourceLabel(kind, botName);
  return (
    <span
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label, title: label })}
      className={`inline-block h-2 w-2 shrink-0 ${SHAPE[kind]}`}
    />
  );
}

/** Pass `botName` where values can also be set on a bot. */
export function ProvenanceLegend({ botName }: { botName?: string }) {
  const kinds: SourceKind[] = botName ? ["default", "global", "bot"] : ["default", "global"];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-white/65">
      {kinds.map((kind) => (
        <span key={kind} className="flex items-center gap-2 whitespace-nowrap">
          <ProvenanceMark kind={kind} decorative />{sourceLabel(kind, botName)}
        </span>
      ))}
    </div>
  );
}
