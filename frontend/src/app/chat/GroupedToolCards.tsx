import React from "react";
import { groupConsecutiveSameName } from "./toolGrouping";
import { TOOL_CARD_GROUP_MIN_WIDTH } from "./toolLayout";
import { useContainerMinWidth } from "./useContainerMinWidth";
import type { ToolActivityCall } from "./activity/agentActivity";
import { splitAtResponseStarts, type ResponseScope } from "./activity/llmResponses";
import { StepCaptionContext } from "./ResponseDivider";
import { useResponseDividersVisible } from "./activity/responseDividerVisibility";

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
  items, getName, getKey, renderCard, getCall, responseScope, className = "flex flex-col gap-x-2.5 gap-y-2",
}: {
  items: T[];
  getName: (item: T) => string;
  getKey: (item: T) => string;
  renderCard: (item: T) => React.ReactNode;
  /** Needed for responseScope (TASK-3062 dropped the run-summary header). */
  getCall?: (item: T) => ToolActivityCall;
  /** TASK-2110: response boundaries of the whole rendering scope (needs
   *  getCall). A dim caption closes each response's calls (TASK-3062); cards never
   *  move, and same-name grids never span a boundary. */
  responseScope?: ResponseScope;
  /** TASK-2688: minimal density draws the divider with almost no vertical room. */
  minimalDividers?: boolean;
  className?: string;
}) {
  const [containerRef, twoCol] = useContainerMinWidth<HTMLDivElement>(TOOL_CARD_GROUP_MIN_WIDTH);
  // TASK-2124: hiding drops only the line; segments (and so grouping) are unchanged.
  const showDividers = useResponseDividersVisible();
  const segments = getCall && responseScope
    ? splitAtResponseStarts(items, getCall, responseScope)
    : [{ startsResponse: undefined, items }];
  return (
    <div ref={containerRef} className={getCall && responseScope ? `@container/tool-groups ${className}` : className}>
      {segments.map((segment) => {
        const first = segment.items[0];
        const responseId = segment.startsResponse;
        const last = segment.items[segment.items.length - 1];
        // TASK-3062: the call's caption belongs to its last step; the card puts
        // it on its row (wide) or on its own line under it (narrow).
        const caption = showDividers && responseId && getCall ? {
          turnId: getCall(first).turnId,
          responseId,
          tools: responseScope?.toolCount.get(responseId) ?? segment.items.length,
        } : null;
        // Every card gets the same wrapper, so toggling or a new last step never remounts one.
        const render = (item: T) => (
          <StepCaptionContext.Provider value={item === last ? caption : null}>{renderCard(item)}</StepCaptionContext.Provider>
        );
        return (
          <React.Fragment key={`seg:${getKey(first)}`}>
            {groupConsecutiveSameName(segment.items, getName).map((group) => (
              <GridGroup key={getKey(group.items[0])} items={group.items} getKey={getKey} renderCard={render} twoCol={twoCol} />
            ))}
          </React.Fragment>
        );
      })}
    </div>
  );
}
