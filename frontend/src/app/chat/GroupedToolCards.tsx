import React from "react";
import { groupConsecutiveSameName } from "./toolGrouping";
import { TOOL_CARD_GROUP_MIN_WIDTH } from "./toolLayout";
import { useContainerMinWidth } from "./useContainerMinWidth";
import ToolRunSummary from "./ToolRunSummary";
import type { ToolActivityCall } from "./activity/agentActivity";
import { splitAtResponseStarts, type ResponseScope } from "./activity/llmResponses";
import ResponseDivider from "./ResponseDivider";
import { useResponseDividersVisible } from "./activity/responseDividerVisibility";
import { useToolCollapseMotion } from "./toolCollapseMotion";

/**
 * Stable wrapper for singleton and multi-card groups. Adding a second call or
 * expanding a card changes only grid placement, never the card's identity.
 */
function GridGroup<T>({ items, getKey, renderCard, twoCol }: {
  items: T[];
  getKey: (item: T) => string;
  renderCard: (item: T) => React.ReactNode;
  twoCol: boolean;
}) {
  return (
    <div className={`grid items-start gap-x-2.5 gap-y-2 [&>.tool-card]:min-w-0 [&>.tool-card[data-tool-owns-row=true]]:col-span-full ${items.length >= 2 && twoCol ? "grid-cols-2" : "grid-cols-1"}`}>
      {items.map((item) => (
        <React.Fragment key={getKey(item)}>{renderCard(item)}</React.Fragment>
      ))}
    </div>
  );
}

/**
 * Pair consecutive same-name compact cards at container widths of 1000px+.
 * Cards that own a row (`toolCardOwnsRow`: clicked, failed or otherwise open)
 * span the grid; ordinary (not dense) placement preserves order.
 * Shared by normal/compact turns, legacy activity and nested subagent tools.
 * Card state stays local; grouping never links expansion between siblings.
 */
export function GroupedToolCards<T>({
  items, getName, getKey, renderCard, getCall, responseScope, minimalDividers = false, className = "flex flex-col gap-x-2.5 gap-y-2",
}: {
  items: T[];
  getName: (item: T) => string;
  getKey: (item: T) => string;
  renderCard: (item: T) => React.ReactNode;
  /** When supplied, a run of two or more calls gets a ToolRunSummary header
   *  (TASK-1979). Callers with their own run header omit it. */
  getCall?: (item: T) => ToolActivityCall;
  /** TASK-2110: response boundaries of the whole rendering scope (needs
   *  getCall). A slim divider precedes each response's first call; cards never
   *  move, and same-name grids never span a boundary. */
  responseScope?: ResponseScope;
  /** TASK-2688: minimal density draws the divider with almost no vertical room. */
  minimalDividers?: boolean;
  className?: string;
}) {
  const [containerRef, twoCol] = useContainerMinWidth<HTMLDivElement>(TOOL_CARD_GROUP_MIN_WIDTH);
  // TASK-2124: hiding drops only the line; segments (and so grouping) are unchanged.
  const showDividers = useResponseDividersVisible();
  // TASK-2572: with Collapse animation off nothing is inserted above streamed cards.
  const [collapseMotion] = useToolCollapseMotion();
  const segments = getCall && responseScope
    ? splitAtResponseStarts(items, getCall, responseScope)
    : [{ startsResponse: undefined, items }];
  return (
    <div ref={containerRef} className={getCall && responseScope ? `@container/tool-groups ${className}` : className}>
      {/* TASK-2124 reopen: the run header counts as a divider, so Hide drops it too. */}
      {showDividers && collapseMotion && getCall && items.length >= 2 && <ToolRunSummary calls={items.map(getCall)} />}
      {segments.map((segment) => {
        const first = segment.items[0];
        const responseId = segment.startsResponse;
        return (
          <React.Fragment key={`seg:${getKey(first)}`}>
            {showDividers && responseId && getCall && (
              <div className={minimalDividers ? undefined : "py-1 @md/tool-groups:py-2"}>
                <ResponseDivider
                  turnId={getCall(first).turnId}
                  responseId={responseId}
                  tools={responseScope?.toolCount.get(responseId) ?? segment.items.length}
                  minimal={minimalDividers}
                />
              </div>
            )}
            {groupConsecutiveSameName(segment.items, getName).map((group) => (
              <GridGroup key={getKey(group.items[0])} items={group.items} getKey={getKey} renderCard={renderCard} twoCol={twoCol} />
            ))}
          </React.Fragment>
        );
      })}
    </div>
  );
}
