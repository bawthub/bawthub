import { formatModelName } from "./threads/threadPresentation";
import type { ReactNode } from "react";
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
  turnId, responseId, tools, minimal = false,
}: { turnId: string; responseId: string; tools: number; minimal?: boolean }) {
  const info = useLlmResponse(turnId, responseId);
  return <ResponseDividerLine responseId={responseId} tools={tools} info={info} minimal={minimal} />;
}

type ResponseStatsProps = { responseId: string; tools: number; info: LlmResponseInfo | undefined; minimal?: boolean };

export function ResponseDividerLine({ responseId, tools, info, minimal = false }: ResponseStatsProps) {
  const u = info?.usage;
  const hitRate = cacheHitPercent(u);
  const waitMs = info?.waitMs;
  const model = formatModelName(info?.model ?? null);
  const pending = info ? info.usageState !== "final" : false;
  const detail = detailText(info, tools);
  return (
    <div
      role="separator"
      aria-label={info?.ordinal ? `Call ${info.ordinal}: ${detail}` : detail}
      title={detail}
      data-response-divider={responseId}
      className={`@container/response grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,auto)_minmax(0,1fr)] items-center gap-x-2 whitespace-nowrap text-caption leading-none text-white/42${minimal ? " py-px" : ""}`}
    >
      <span aria-hidden="true" className={minimal ? "h-px bg-linear-to-r from-transparent to-white/16" : "h-px bg-white/16"} />
      <span className={minimal
        ? "flex min-w-0 items-center gap-1.5 overflow-hidden"
        : "flex min-w-0 items-center gap-1.5 overflow-hidden py-[3px]"}>
        <span className="shrink-0 font-semibold text-white/66">{info?.ordinal ? `Call ${info.ordinal}` : "Call"}</span>
        <span aria-hidden="true" className="text-white/25">·</span>
        <span className="shrink-0 tabular-nums">{tools} {tools === 1 ? "tool" : "tools"}</span>
        {model && (
          <>
            <span aria-hidden="true" className="hidden text-white/25 @[32rem]/response:inline">·</span>
            <span className="hidden truncate @[32rem]/response:inline">{model}</span>
          </>
        )}
        {u?.inputTokens !== undefined && (
          <>
            <span aria-hidden="true" className="text-white/25">·</span>
            <span className="shrink-0 tabular-nums">
              ↑{formatTokenCount(u.inputTokens)}
              {u.outputTokens !== undefined && (
                // Narrow: the output count yields to the wait.
                <span className={waitMs !== undefined ? "hidden @[32rem]/response:inline" : undefined}>
                  {` ↓${formatTokenCount(u.outputTokens)}`}
                </span>
              )}
              {pending && <span className="text-white/30">{info?.usageState === "partial" ? " partial" : "…"}</span>}
            </span>
          </>
        )}
        {hitRate !== undefined && (
          <>
            <span aria-hidden="true" className="text-white/25">·</span>
            <span className="shrink-0 tabular-nums">cache {hitRate}%</span>
          </>
        )}
        {waitMs !== undefined && (
          <>
            <span aria-hidden="true" className="text-white/25">·</span>
            <span
              data-response-wait={waitMs >= SLOW_WAIT_MS ? "slow" : "ok"}
              className={`shrink-0 tabular-nums${waitMs >= SLOW_WAIT_MS ? " text-amber-300/80" : ""}`}
            >
              wait {formatDuration(waitMs)}
            </span>
          </>
        )}
      </span>
      <span aria-hidden="true" className={minimal ? "h-px bg-linear-to-r from-white/16 to-transparent" : "h-px bg-white/16"} />
    </div>
  );
}
