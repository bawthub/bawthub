import React from "react";
import { groupConsecutiveSameName } from "./toolGrouping";
import { TOOL_GROUP_WIDTHS, toolGroupColumns } from "./toolLayout";
import { returnsPictures } from "./toolResults/summaries";
import { useContainerWidthStep } from "./useContainerMinWidth";
import type { ToolActivityCall } from "./activity/agentActivity";
import { splitAtResponseStarts, type ResponseScope } from "./activity/llmResponses";
import ResponseDivider from "./ResponseDivider";
import { useResponseDividersVisible } from "./activity/responseDividerVisibility";

/**
 * Stable wrapper for singleton and multi-card groups. Adding a second call or
 * expanding a card changes only grid placement, never the card's identity.
 */
function GridGroup<T>({ items, getKey, renderCard, columns, last }: {
  items: T[];
  getKey: (item: T) => string;
  renderCard: (item: T, followed: boolean) => React.ReactNode;
  columns: string;
  /** The newest thing in the reply, if it is in this group. */
  last?: T;
}) {
  return (
    <div className={`grid items-start gap-x-2.5 gap-y-2 [&>.tool-card]:min-w-0 [&>.tool-card[data-tool-owns-row=true]]:col-span-full ${columns}`}>
      {items.map((item) => (
        <React.Fragment key={getKey(item)}>{renderCard(item, item !== last)}</React.Fragment>
      ))}
    </div>
  );
}

/**
 * Pair consecutive same-name compact cards at container widths of 1000px+, and
 * picture-only cards sooner (`toolGroupColumns`).
 * Cards that own a row (`toolCardOwnsRow`: clicked, failed or otherwise open)
 * span the grid; ordinary (not dense) placement preserves order.
 * Shared by normal/compact turns, legacy activity and nested subagent tools.
 * Card state stays local; grouping never links expansion between siblings.
 */
export function GroupedToolCards<T>({
  items, getName, getKey, renderCard, getCall, responseScope, minimalDivider, className = "flex flex-col gap-x-2.5 gap-y-2", followed = false,
}: {
  items: T[];
  getName: (item: T) => string;
  getKey: (item: T) => string;
  /** `followed`: something is drawn after this card (TASK-3873). A card that
   *  opened itself closes in that same render, so what follows is painted
   *  where it stays. */
  renderCard: (item: T, followed: boolean) => React.ReactNode;
  /** The call behind an item; response dividers need it. */
  getCall?: (item: T) => ToolActivityCall;
  /** TASK-2110: response boundaries of the whole rendering scope (needs
   *  getCall). A slim divider precedes each response's first call; cards never
   *  move, and same-name grids never span a boundary. */
  responseScope?: ResponseScope;
  /** TASK-2688: minimal density draws the divider with almost no vertical room.
   *  Asked of the card right below it, never of the whole run: a card joining
   *  the run would otherwise resize the dividers above and move every card
   *  already on screen (TASK-3873). */
  minimalDivider?: (item: T) => boolean;
  className?: string;
  /** Something is already drawn after this whole run. */
  followed?: boolean;
}) {
  const last = followed ? undefined : items[items.length - 1];
  const [containerRef, step] = useContainerWidthStep<HTMLDivElement>(TOOL_GROUP_WIDTHS);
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
        const minimal = minimalDivider?.(first) ?? false;
        return (
          <React.Fragment key={`seg:${getKey(first)}`}>
            {showDividers && responseId && getCall && (
              <div className={minimal ? undefined : "py-1 @md/tool-groups:py-2"}>
                <ResponseDivider
                  turnId={getCall(first).turnId}
                  responseId={responseId}
                  tools={responseScope?.toolCount.get(responseId) ?? segment.items.length}
                  minimal={minimal}
                />
              </div>
            )}
            {groupConsecutiveSameName(segment.items, getName).map((group) => (
              <GridGroup key={getKey(group.items[0])} items={group.items} getKey={getKey} renderCard={renderCard} last={last}
                columns={toolGroupColumns(step, group.items.length, returnsPictures(group.name))} />
            ))}
          </React.Fragment>
        );
      })}
    </div>
  );
}
