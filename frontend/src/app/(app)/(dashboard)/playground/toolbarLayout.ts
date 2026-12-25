/**
 * The Playground viewer's one-row toolbar (TASK-3801, design TASK-3802): which
 * actions show at a given width, and which fold into More. Every button has a
 * fixed width, so Approve never moves or resizes when its word changes.
 */
export type ToolId =
  | "version" | "approve" | "reply" | "chat" | "fit" | "full" | "shot" | "unread" | "archive" | "trash" | "more" | "close";

/** Left to right. The second group sits at the right edge, Delete well away from Approve. */
const ORDER: ToolId[] = ["version", "approve", "reply", "chat", "fit", "full", "shot", "unread", "archive", "trash", "close"];
const RIGHT_GROUP = new Set<ToolId>(["fit", "full", "shot", "unread", "archive", "trash", "more", "close"]);
/** First to go into More when the row is too narrow. Version, Approve and Close always stay. */
const FOLD_ORDER: ToolId[] = ["trash", "archive", "unread", "shot", "chat", "full", "fit", "reply"];

const WIDTHS: Record<ToolId, number> = {
  version: 54, approve: 72, reply: 46, chat: 52, fit: 44, full: 44, shot: 72, unread: 58, archive: 58, trash: 52, more: 44, close: 44,
};
/** The row's left and right padding together. */
const PADDING = 16;
const ROOMY = 650;

export type ToolbarLayout = {
  shown: ToolId[];
  /** In the More menu, in toolbar order. */
  folded: ToolId[];
  gap: number;
  widthOf: (id: ToolId) => number;
  /** First button of the right-hand group. */
  split: ToolId | undefined;
};

export function toolbarLayout(width: number, available: (id: ToolId) => boolean): ToolbarLayout {
  const gap = width >= ROOMY ? 7 : 3;
  const extra = width >= ROOMY ? 12 : 0;
  const widthOf = (id: ToolId) => WIDTHS[id] + extra;
  const cost = (ids: ToolId[]) => PADDING + (ids.length - 1) * gap + ids.reduce((sum, id) => sum + widthOf(id), 0);
  const all = ORDER.filter(available);
  let shown = all;
  if (cost(shown) > width) {
    shown = [...all.slice(0, -1), "more", "close"];
    for (const id of FOLD_ORDER) {
      if (cost(shown) <= width) break;
      shown = shown.filter((other) => other !== id);
    }
  }
  return {
    shown,
    folded: all.filter((id) => !shown.includes(id)),
    gap,
    widthOf,
    split: shown.find((id) => RIGHT_GROUP.has(id)),
  };
}
