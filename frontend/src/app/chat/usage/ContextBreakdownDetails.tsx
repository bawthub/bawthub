import React from "react";
import type { TokenUsage } from "../messageTypes";
import { contextSegments, missingBreakdownReason, parseContextBreakdown } from "./contextBreakdown";

const fmt = (value: number) => value.toLocaleString();

function DetailList({ label, total, included, tokens, top, catalog = false, deferredTokens }: {
  label: string;
  total: number;
  included?: number;
  tokens: number;
  top: { name: string; tokens: number }[];
  catalog?: boolean;
  deferredTokens?: number;
}): React.ReactElement {
  return <details className="border-t border-white/10 text-caption">
    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded px-1 text-white/80 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-cyan-300 [&::-webkit-details-marker]:hidden">
      <span className="min-w-0 leading-snug">{label} <span className="text-white/55">({included !== undefined ? `${included} of ${total}` : total})</span>
        {catalog && <span className="block text-caption text-white/55">Catalog size · loaded tokens in bar</span>}
      </span>
      <span className="shrink-0 text-right font-mono tabular-nums text-white/80">{fmt(tokens)} <span aria-hidden="true">⌄</span>
        {catalog && <span className="block text-caption text-white/55">catalog tokens</span>}
      </span>
    </summary>
    {(top.length > 0 || deferredTokens !== undefined) ? <div className="pb-2 pl-1">
      {deferredTokens !== undefined && <p className="text-caption text-white/55">{fmt(deferredTokens)} deferred definition tokens · not loaded</p>}
      {top.length > 0 && <>
        <p className="text-caption text-white/55">{top.length < total ? `Largest ${top.length} of ${total}` : `All ${top.length}`}</p>
        <ol>
          {top.map((item, index) => <li key={`${item.name}-${index}`} className="flex min-w-0 justify-between gap-2 py-1.5 text-white/70">
            <span className="min-w-0 break-words">{item.name}</span>
            <span className="shrink-0 font-mono tabular-nums">{fmt(item.tokens)}</span>
          </li>)}
        </ol>
      </>}
    </div> : <p className="pb-2 pl-1 text-white/55">No per-item counts reported.</p>}
  </details>;
}

/** Native CLI /context composition, with the legacy input/cache/output rows left outside this component. */
export default function ContextBreakdownDetails({ usage }: { usage: TokenUsage }): React.ReactElement {
  const breakdown = parseContextBreakdown(usage.context_breakdown);
  if (!breakdown) return <p className="border-t border-white/10 pt-2 text-caption text-white/50">{missingBreakdownReason(usage)}</p>;
  const segments = contextSegments(breakdown.categories, breakdown.messageBreakdown);
  const measured = segments.reduce((sum, item) => sum + item.tokens, 0);
  const messagesTotal = segments.reduce((sum, item) => sum + (item.messagePart ? item.tokens : 0), 0);
  const messagesEstimated = segments.some((item) => item.estimated);
  const reasoningCounted = segments.some((item) => item.messagePart && !item.estimated);
  const category = (name: RegExp) => breakdown.categories.find((item) => name.test(item.name))?.tokens;
  const deferred = (name: RegExp) => breakdown.categories.find((item) => item.isDeferred && name.test(item.name))?.tokens;
  const freeSpace = category(/^free space$/i);
  const autoCompactBuffer = category(/^auto-?compact buffer$/i);
  const compactBuffer = category(/^compact buffer$/i);
  const deferredMcp = deferred(/^mcp tools \(deferred\)$/i);
  const deferredSystemTools = deferred(/^system tools \(deferred\)$/i);
  const share = (n: number) => measured > 0 ? n / measured * 100 : 0;
  const proxyEstimate = usage.resident_source !== "claude_sdk_context";

  return <section aria-label="Context composition" className="context-breakdown space-y-2 border-t border-white/10 pt-2.5">
    <div className="flex items-baseline justify-between gap-2">
      <h3 className="text-caption font-medium text-white/90">In the context</h3>
      <span className="font-mono text-caption tabular-nums text-white/65">{fmt(measured)} category tokens</span>
    </div>
    {proxyEstimate && <p className="text-caption leading-snug text-white/55">Proxy category counts are CLI estimates. The context total above uses provider usage.</p>}
    {measured > 0 ? <figure className="space-y-2">
      <div className="context-breakdown-bar flex h-5 w-full gap-[2px] overflow-hidden rounded-md" role="img" aria-label="Context category shares; counts are listed below">
        {segments.map((item) => <span key={item.name}
          className={`context-breakdown-mark context-breakdown-${item.color} h-full min-w-px basis-0`}
          style={{ flexGrow: item.tokens }} aria-hidden="true" />)}
      </div>
      <figcaption aria-label="Category legend" className="space-y-1">
        {segments.map((item) => <div key={item.name} className="flex min-w-0 items-start gap-1.5 text-caption leading-4 text-white/75">
          <span aria-hidden="true" className={`context-breakdown-key context-breakdown-${item.color} h-2.5 w-2.5 shrink-0 rounded-[2px]`} />
          <span className="min-w-0 flex-1 break-words">{item.name}</span>
          <span className="shrink-0 text-right font-mono tabular-nums text-white/70">{item.estimated ? "≈" : item.lowerBound ? "≥" : ""}{fmt(item.tokens)} <span className="text-white/50">· {share(item.tokens).toFixed(1)}%</span></span>
        </div>)}
        {messagesEstimated && <p className="pt-1 text-caption leading-snug text-white/55">
          Messages {fmt(messagesTotal)} total · {reasoningCounted
            ? "reasoning from provider counts, the rest estimated from transcript mix."
            : "split estimated from transcript mix."}
        </p>}
      </figcaption>
    </figure> : <p className="text-caption text-white/60">No category token counts reported.</p>}
    {freeSpace !== undefined && <div className="border-t border-white/10 pt-2 text-caption text-white/70">
      <div className="flex justify-between gap-2"><span>{autoCompactBuffer !== undefined ? "Room before auto-compact" : "Free space"}</span><span className="font-mono tabular-nums">{fmt(freeSpace)}</span></div>
      {autoCompactBuffer !== undefined && <p className="pt-0.5 text-caption text-white/50">{fmt(autoCompactBuffer)} token auto-compact buffer reserved separately</p>}
      {compactBuffer !== undefined && <p className="pt-0.5 text-caption text-white/50">{fmt(compactBuffer)} token compact buffer reserved separately</p>}
    </div>}
    <div className="space-y-1 border-t border-white/10 pt-2 text-caption text-white/70" aria-label="Initial-load details">
      {breakdown.systemPromptSections && <div className="flex justify-between gap-2"><span>System prompt sections</span><span className="font-mono tabular-nums">{fmt(breakdown.systemPromptSections.tokens)}</span></div>}
      {breakdown.memoryFiles && <div className="flex justify-between gap-2"><span>Memory files ({breakdown.memoryFiles.total})</span><span className="font-mono tabular-nums">{fmt(breakdown.memoryFiles.tokens)}</span></div>}
      {breakdown.skills && <DetailList label="Skills" {...breakdown.skills} />}
      {breakdown.mcpTools && <DetailList label="MCP tools available" catalog deferredTokens={deferredMcp} {...breakdown.mcpTools} />}
      {deferredSystemTools !== undefined && <div className="flex justify-between gap-2 border-t border-white/10 py-2">
        <span>System tools available · not loaded</span><span className="shrink-0 font-mono tabular-nums">{fmt(deferredSystemTools)} <span className="text-white/50">tokens</span></span>
      </div>}
    </div>
  </section>;
}
