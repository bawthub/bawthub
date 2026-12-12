import { createContext, useContext, type ReactNode } from "react";
import type { ToolActivityCall } from "./activity/agentActivity";
import {
  SLOW_WAIT_MS, cacheHitPercent, formatDuration, formatTokenCount, responseStartOf, useLlmResponse, type LlmResponseInfo, type ResponseScope,
} from "./activity/llmResponses";
import { useResponseDividersVisible } from "./activity/responseDividerVisibility";

/**
 * The divider for a timeline item that sits outside a tool run (an
 * AskUserQuestion), rendered at that item's own slot when it opens its LLM
 * response. Null otherwise, so callers can render it unconditionally.
 */
export function ResponseBoundary({
  call, scope, frame, minimal = false,
}: { call: ToolActivityCall; scope: ResponseScope | undefined; frame?: (line: ReactNode) => ReactNode; minimal?: boolean }) {
  const visible = useResponseDividersVisible();
  const responseId = responseStartOf(call, scope);
  // Hidden: no line and no frame, so no empty gutter row is left behind.
  if (!visible || !responseId || !scope) return null;
  const line = <ResponseDivider turnId={call.turnId} responseId={responseId} tools={scope.toolCount.get(responseId) ?? 1} minimal={minimal} />;
  return <>{frame ? frame(line) : line}</>;
}

function detailText(info: LlmResponseInfo | undefined, tools: number): string {
  const parts = [`${tools} ${tools === 1 ? "tool" : "tools"} requested in this LLM response`];
  if (info?.model) parts.push(`Model ${info.model}`);
  const u = info?.usage;
  if (u?.inputTokens !== undefined) parts.push(`Input ${u.inputTokens.toLocaleString()} tokens`);
  if (u?.cacheReadTokens !== undefined) parts.push(`cache read ${u.cacheReadTokens.toLocaleString()}`);
  if (u?.cacheWriteTokens !== undefined) parts.push(`cache write ${u.cacheWriteTokens.toLocaleString()}`);
  const hitRate = cacheHitPercent(u);
  if (hitRate !== undefined) parts.push(`cache hit ${hitRate}%`);
  if (u?.outputTokens !== undefined) parts.push(`Output ${u.outputTokens.toLocaleString()} tokens`);
  if (info?.waitMs !== undefined || info?.streamMs !== undefined) {
    const timing = [
      info.waitMs !== undefined ? `Waited ${formatDuration(info.waitMs)} for first token` : undefined,
      info.streamMs !== undefined ? `streamed ${formatDuration(info.streamMs)}` : undefined,
    ].filter(Boolean).join(" · ");
    parts.push(`${timing} (measured at the bridge; includes Claude Code overhead and SDK retries)`);
  }
  if (info && info.usageState !== "final") {
    parts.push(info.usageState === "partial" ? "Usage partial (no final count)" : "Usage provisional");
  }
  return parts.join(" · ");
}

/**
 * TASK-2110: the very slim boundary before the tools one LLM response
 * requested — "Call N · K tools · model · ↑in ↓out · cache 98% · wait 3.2s" —
 * centered between two rules. Minimal density (TASK-2688) keeps the original
 * TASK-2110 look, a pill between fading rules, with its vertical padding cut.
 * Exact counts stay in the accessible label and tooltip.
 */
export default function ResponseDivider({
  turnId, responseId, tools, minimal = false, inline = false,
}: { turnId: string; responseId: string; tools: number; minimal?: boolean; inline?: boolean }) {
  const info = useLlmResponse(turnId, responseId);
  return <ResponseDividerLine responseId={responseId} tools={tools} info={info} minimal={minimal} inline={inline} />;
}

/** TASK-3062: the caption of the call whose last step this card is. */
export type StepCaption = { turnId: string; responseId: string; tools: number };
export const StepCaptionContext = createContext<StepCaption | null>(null);

/**
 * TASK-3062: a call's caption on its last step. From 36rem (the card's width)
 * it sits dim and right-aligned on the step row; narrower it keeps its own line
 * under the step. Both render live and saved, so the row never changes height.
 */
export function StepCaptionSlot({ placement }: { placement: "row" | "below" }) {
  const caption = useContext(StepCaptionContext);
  if (!caption) return null;
  return placement === "row"
    ? <span className="ml-auto hidden shrink-0 @[36rem]/tool-card:flex @[36rem]/tool-card:[&+*]:ml-0"><ResponseDivider {...caption} inline /></span>
    : <div className="px-2 pb-1 @[36rem]/tool-card:hidden"><ResponseDivider {...caption} /></div>;
}

type ResponseStatsProps = { responseId: string; tools: number; info: LlmResponseInfo | undefined; minimal?: boolean; inline?: boolean };

export function ResponseDividerLine({ responseId, tools, info, inline = false }: ResponseStatsProps) {
  const u = info?.usage;
  const hitRate = cacheHitPercent(u);
  const waitMs = info?.waitMs;
  const pending = info ? info.usageState !== "final" : false;
  const detail = detailText(info, tools);
  // TASK-3062: a dim, left-aligned caption closing the call's steps, in words.
  // The tool count and model live in the rows and the receipt; the tooltip and
  // label keep the full detail.
  return (
    <div
      role="separator"
      aria-label={info?.ordinal ? `Call ${info.ordinal}: ${detail}` : detail}
      title={detail}
      data-response-divider={responseId}
      className={`flex min-w-0 ${inline ? "flex-nowrap overflow-hidden" : "flex-wrap"} items-baseline gap-x-1 text-caption leading-5 tabular-nums text-white/38 [&>span]:whitespace-nowrap`}
    >
      <span className="shrink-0 font-semibold text-white/55">{info?.ordinal ? `Call ${info.ordinal}` : "Call"}</span>
      {u?.inputTokens !== undefined && (
        <span className="shrink-0">
          <span aria-hidden="true" className="text-white/25">· </span>
          {formatTokenCount(u.inputTokens)} in
          {u.outputTokens !== undefined && `, ${formatTokenCount(u.outputTokens)} out`}
          {pending && <span className="text-white/30">{info?.usageState === "partial" ? " partial" : "…"}</span>}
        </span>
      )}
      {hitRate !== undefined && (
        <span className="shrink-0"><span aria-hidden="true" className="text-white/25">· </span>{hitRate}% cached</span>
      )}
      {waitMs !== undefined && (
        <span
          data-response-wait={waitMs >= SLOW_WAIT_MS ? "slow" : "ok"}
          className={`shrink-0${waitMs >= SLOW_WAIT_MS ? " text-amber-300/80" : ""}`}
        >
          <span aria-hidden="true" className="text-white/25">· </span>waited {formatDuration(waitMs)}
        </span>
      )}
    </div>
  );
}
