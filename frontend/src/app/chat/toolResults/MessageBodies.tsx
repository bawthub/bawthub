"use client";

/**
 * Readable bodies for the message lookup tools (TASK-1556): messages_find,
 * messages_context and messages_get_by_id.
 */

import React from "react";
import type { ToolResultBodyProps } from "./bodyProps";
import { BotSlug, LABEL, MessageLine, ParsedResultBody } from "./ResultBodyParts";
import { parseMessageById, parseMessageList, parseMessagesContext, parseMessagesFind, type FindView, type MessageRow, type ThreadView } from "./messageResults";
import { persistedOutput, plural, unwrapToolResult } from "./parse";

function Rows({ rows, expanded, anchor }: { rows: MessageRow[]; expanded: boolean; anchor?: string }) {
  return (
    <ul className="min-w-0 space-y-0.5">
      {rows.map((row) => <MessageLine key={row.id} row={row} expanded={expanded} highlight={row.id === anchor} />)}
    </ul>
  );
}

export function FindResultView({ view, expanded }: { view: FindView; expanded: boolean }) {
  const bestIds = new Set(view.best.map((row) => row.id));
  const latest = view.latest.filter((row) => !bestIds.has(row.id));
  return (
    <>
      {view.bots.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption text-white/55">
          {view.bots.map(([bot, count]) => (
            <span key={bot} className="inline-flex items-center gap-1"><BotSlug slug={bot} /><span className="tabular-nums">{count}</span></span>
          ))}
        </div>
      )}
      {view.best.length === 0 && latest.length === 0 && view.dreams.length === 0 && <p className="text-caption text-white/50">No messages found.</p>}
      {view.best.length > 0 && (
        <section className="min-w-0 space-y-0.5"><h4 className={LABEL}>Best matches</h4><Rows rows={view.best} expanded={expanded} /></section>
      )}
      {latest.length > 0 && (
        <section className="min-w-0 space-y-0.5"><h4 className={LABEL}>Latest</h4><Rows rows={latest} expanded={expanded} /></section>
      )}
      {view.dreams.length > 0 && (
        <section className="min-w-0 space-y-0.5"><h4 className={LABEL}>Dreams</h4><Rows rows={view.dreams} expanded={expanded} /></section>
      )}
    </>
  );
}

export function ThreadResultView({ view, expanded }: { view: ThreadView; expanded: boolean }) {
  return (
    <>
      {view.moreBefore && <p className="pl-1.5 text-caption text-white/40">Earlier messages not shown</p>}
      <Rows rows={[...view.before, view.anchor, ...view.after]} expanded={expanded} anchor={view.anchor.id} />
      {view.moreAfter && <p className="pl-1.5 text-caption text-white/40">Later messages not shown</p>}
    </>
  );
}

function findNotes(view: FindView): string[] {
  const shown = new Set([...view.best, ...view.latest].map((row) => row.id)).size;
  return [
    view.total > shown ? `${plural(view.total, "hit")} in all; ${shown} shown.` : null,
    view.rung ? `Matched by ${view.rung.replace(/_/g, " ")}.` : null,
    view.noMatchReason === "exhausted" ? "No more pages." :
      view.noMatchReason === "page_limit" ? "Page limit reached." :
        view.noMatchReason === "no_searchable_terms" ? "The query had no searchable words." : null,
  ].filter((note): note is string => !!note);
}

export function MessagesFindBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseMessagesFind} notes={findNotes}>
      {(view) => <FindResultView view={view} expanded={props.expanded} />}
    </ParsedResultBody>
  );
}

export function MessagesContextBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseMessagesContext}>
      {(view) => <ThreadResultView view={view} expanded={props.expanded} />}
    </ParsedResultBody>
  );
}

export function MessageByIdBody(props: ToolResultBodyProps) {
  const args = props.call.arguments;
  const parse = React.useCallback((raw: unknown) => parseMessageById(raw, args), [args]);
  return (
    <ParsedResultBody {...props} parse={parse}>
      {(view) => <ThreadResultView view={view} expanded={props.expanded} />}
    </ParsedResultBody>
  );
}

/** TASK-3260: messages_get, messages_preview_recent, messages_search_all and messages_add. */
export function MessageListBody(props: ToolResultBodyProps) {
  const args = props.call.arguments;
  const parse = React.useCallback((raw: unknown) => parseMessageList(raw, args), [args]);
  const persisted = unwrapToolResult(props.call.result, persistedOutput);
  // TASK-3605: the rows come from the harness's preview, not the whole result.
  const notes = () => (persisted ? [`Preview only: the bot saw the start of a ${persisted.size ?? "large"} result.`] : []);
  return (
    <ParsedResultBody {...props} parse={parse} notes={notes}>
      {(rows) => rows.length === 0
        ? <p className="text-caption text-white/50">No messages.</p>
        : <Rows rows={rows} expanded={props.expanded} />}
    </ParsedResultBody>
  );
}
