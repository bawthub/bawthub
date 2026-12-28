"use client";

/**
 * Readable bodies for agent context health/reset, sessions and the self_*
 * readers (TASK-2620). Raw stays in the footer via ParsedResultBody.
 */

import { TextBlock } from "./ReadableFields";
import React from "react";
import type { ToolResultBodyProps } from "./bodyProps";
import { BotSlug, LABEL, ParsedResultBody, TEXT, When } from "./ResultBodyParts";
import { Empty, LINE, MUTED, Pairs, ROW, StatusPill } from "./ControlBodies";
import { humanize, plural } from "./parse";
import {
  contextTone, groupedNumber, parseContextHealth, parseContextReset, parseSelfModel, parseSelfRecap, parseSelfTail, parseSessions,
  parseSystemPrompt, policyLabel, tokenCount, type ModelRef, type SessionRow,
} from "./agentResults";
import { useToolFullView } from "../toolFullView";

const BAR = { good: "bg-emerald-400/70", wait: "bg-amber-300/70", bad: "bg-rose-400/75" } as const;
const MONO = "min-w-0 break-all font-mono text-white/85";
const short = (id: string) => id.slice(0, 8);

function useArgsParse<T>(call: ToolResultBodyProps["call"], parse: (raw: unknown, args?: unknown) => T | null) {
  return React.useCallback((raw: unknown) => parse(raw, call.arguments), [call.arguments, parse]);
}

/* ─── agent_context_health ───────────────────────────── */

export function ContextHealthBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseContextHealth}
      notes={(view) => (view.estimated ? ["Usage is an estimate until the next provider turn reports it."] : [])}>
      {(view) => {
        const tone = view.state === "healthy" || view.state === "unknown" ? contextTone(view) : /critical|over/i.test(view.state) ? "bad" : "wait";
        const pairs: [string, string][] = [];
        if (view.used != null) pairs.push(["In use", `${groupedNumber(view.used)} tokens`]);
        if (view.ceiling != null) pairs.push(["Limit", `${groupedNumber(view.ceiling)} tokens${view.ceilingSource ? ` (${view.ceilingSource})` : ""}`]);
        if (view.remaining != null) pairs.push(["Left", `${groupedNumber(view.remaining)} tokens`]);
        if (view.disagreement) {
          pairs.push(["Configured", view.disagreement.configured != null ? tokenCount(view.disagreement.configured) : "not set"]);
          pairs.push(["Provider", view.disagreement.provider != null ? tokenCount(view.disagreement.provider) : "unknown"]);
        }
        return (
          <>
            <div className={LINE} role="status">
              {view.bot && <BotSlug slug={view.bot} />}
              <StatusPill status={view.state} tone={tone} />
              {view.ratio != null && <span className="tabular-nums text-white/70">{Math.round(view.ratio * 100)}% used</span>}
              {view.promptStale && <StatusPill status="prompt changed" tone="wait" />}
              <span className="ml-auto"><When at={view.observedAt} /></span>
            </div>
            {view.ratio != null && (
              <div className="h-1.5 min-w-0 overflow-hidden rounded bg-white/10" aria-hidden>
                <div className={`h-full rounded ${BAR[contextTone(view)]}`} style={{ width: `${Math.min(100, Math.max(1, view.ratio * 100))}%` }} />
              </div>
            )}
            <Pairs pairs={pairs} />
            {view.lastAction && (
              <p className={MUTED}>
                Last action: {humanize(view.lastAction.action)}
                {view.lastAction.reason && <>: <span className="text-white/70">{view.lastAction.reason}</span></>}
              </p>
            )}
          </>
        );
      }}
    </ParsedResultBody>
  );
}

/* ─── agent_context_reset ────────────────────────────── */

export function ContextResetBody(props: ToolResultBodyProps) {
  const parse = useArgsParse(props.call, parseContextReset);
  return (
    <ParsedResultBody {...props} parse={parse}>
      {(view) => (
        <>
          <div className={LINE} role="status">
            {view.bot && <BotSlug slug={view.bot} />}
            <StatusPill status={view.ok ? "reset" : view.outcome ?? "failed"} tone={view.ok ? "good" : "bad"} />
            {view.policy && <span className="text-white/50">{policyLabel(view.policy)}</span>}
            {view.stage && !view.ok && <span className="text-white/45">at {view.stage}</span>}
          </div>
          {!view.ok && view.reason && <p className="text-caption text-rose-100/80">{view.reason}</p>}
          {view.ok && (view.oldSession || view.newSession) && (
            <p className={`${LINE} font-mono text-white/60`}>
              {view.oldSession && <span title={view.oldSession}>{short(view.oldSession)}</span>}
              <span aria-label="replaced by">→</span>
              {view.newSession && <span title={view.newSession} className="text-white/85">{short(view.newSession)}</span>}
            </p>
          )}
          {view.why && <p className={`${TEXT} text-white/70`}>{view.why}</p>}
        </>
      )}
    </ParsedResultBody>
  );
}

/* ─── sessions_* ─────────────────────────────────────── */

function SessionLine({ row }: { row: SessionRow }) {
  const full = useToolFullView();
  const tone = row.status === "active" ? "good" : "wait";
  return (
    <li className={ROW} data-session-id={row.id}>
      <div className={LINE}>
        {row.bot && <BotSlug slug={row.bot} />}
        {row.status && <StatusPill status={row.status} tone={tone} />}
        <span className="font-mono text-white/50" title={row.id}>{short(row.id)}</span>
        <span className="ml-auto"><When at={row.startedAt} /></span>
      </div>
      {row.title && <p className={`${TEXT} ${full ? "" : "line-clamp-2"}`}>{row.title}</p>}
      {(row.model || row.messages != null) && (
        <p className={MUTED}>
          {[row.model, row.messages != null ? `${plural(row.messages, "message")} seeded` : null,
            row.tokens ? `~${tokenCount(row.tokens)} tokens` : null].filter(Boolean).join(" · ")}
        </p>
      )}
    </li>
  );
}

export function SessionsBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseSessions}>
      {(view) => view.kind === "closed" ? (
        <p className={LINE} role="status">
          <StatusPill status={view.closed ? "closed" : "no change"} tone={view.closed ? "good" : "wait"} />
        </p>
      ) : view.kind === "rotated" ? (
        <p className={LINE} role="status">
          {/get_or_create/.test(props.call.name) ? (
            <><StatusPill status="active" tone="good" /><span className="text-white/60">Active session</span></>
          ) : (
            <><StatusPill status="rotated" tone="good" /><span className="text-white/60">New session</span></>
          )}
          <span className={MONO}>{view.id}</span>
        </p>
      ) : view.kind === "list" && view.rows.length === 0 ? <Empty>No sessions match.</Empty> : (
        <ul className="min-w-0 space-y-0.5">
          {(view.kind === "list" ? view.rows : [view.row]).map((row) => <SessionLine key={row.id} row={row} />)}
        </ul>
      )}
    </ParsedResultBody>
  );
}

/* ─── self_model ─────────────────────────────────────── */

function modelDetail(ref: ModelRef): string {
  return [ref.accessPath, ref.harness, ref.contextWindow ? `${tokenCount(ref.contextWindow)} context` : null].filter(Boolean).join(" · ");
}

export function SelfModelBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseSelfModel} notes={(view) => (view.note ? [view.note] : [])}>
      {(view) => {
        const isSwitch = view.action === "switch";
        const switched = isSwitch && view.switched === true;
        return (
          <>
            <div className={LINE} role="status">
              {view.bot && <BotSlug slug={view.bot} />}
              {switched && view.previous && view.changed !== false && (
                <><span className="font-mono text-white/55">{view.previous.model}</span><span className="text-white/40" aria-label="to">→</span></>
              )}
              {(view.current ?? view.previous) && <span className="font-mono text-white/90">{(view.current ?? view.previous)!.model}</span>}
              {isSwitch && (
                <StatusPill status={!switched ? "refused" : view.changed === false ? "unchanged" : "switched"} tone={!switched ? "bad" : view.changed === false ? "wait" : "good"} />
              )}
            </div>
            {view.error && <p className="text-caption text-rose-100/80">{view.error}</p>}
            {view.current && modelDetail(view.current) && <p className={MUTED}>{modelDetail(view.current)}</p>}
            {view.continued && (
              <p className={view.continued.state === "queued" ? MUTED : "text-caption text-amber-100/80"}>
                {view.continued.state === "queued" ? "Follow-up turn queued" : view.continued.state === "uncertain" ? "Follow-up turn may not have queued" : "Follow-up turn not queued"}
                {view.continued.error && <>: {view.continued.error}</>}
              </p>
            )}
            {view.options.length > 0 && (
              <section className="min-w-0 space-y-0.5">
                <h4 className={LABEL}>{plural(view.options.length, "option")}</h4>
                <ul className="min-w-0 space-y-0.5">
                  {view.options.map((option, index) => (
                    <li key={`${option.endpointId ?? option.model}-${index}`} className={`${LINE} ${ROW}`} data-endpoint-id={option.endpointId}>
                      <span className={option.endpointId && option.endpointId === view.current?.endpointId ? "font-mono text-cyan-100" : "font-mono text-white/80"}>{option.model}</span>
                      <span className="text-white/45">{modelDetail(option)}</span>
                      {option.endpointId && <span className="ml-auto font-mono text-white/35">#{option.endpointId}</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        );
      }}
    </ParsedResultBody>
  );
}

/* ─── self_system_prompt ─────────────────────────────── */

function Sample({ lines, sign, tone }: { lines: string[]; sign: string; tone: string }) {
  if (!lines.length) return null;
  return (
    <ul className="min-w-0 space-y-0.5 font-mono text-caption">
      {lines.map((line, index) => <li key={index} className={`${tone} whitespace-pre-wrap break-words [overflow-wrap:anywhere]`}>{sign} {line}</li>)}
    </ul>
  );
}

export function SystemPromptBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseSystemPrompt} notes={(view) => (view.note ? [view.note] : [])}>
      {(view) => (
        <>
          <div className={LINE} role="status">
            {view.bot && <BotSlug slug={view.bot} />}
            {view.name && <span className="text-white/60">{view.name}</span>}
            {view.edit && <StatusPill status={view.edit.updated ? "updated" : "unchanged"} tone={view.edit.updated ? "good" : "wait"} />}
            {view.edit?.oldLength != null && view.edit.newLength != null && (
              <span className="tabular-nums text-white/50">{groupedNumber(view.edit.oldLength)} → {groupedNumber(view.edit.newLength)} characters</span>
            )}
            {!view.edit && view.length != null && <span className="tabular-nums text-white/50">{groupedNumber(view.length)} characters</span>}
            <span className="ml-auto"><When at={view.updatedAt} /></span>
          </div>
          {view.edit && (view.edit.added != null || view.edit.removed != null) && (
            <p className={MUTED}>{plural(view.edit.added ?? 0, "line")} added · {plural(view.edit.removed ?? 0, "line")} removed</p>
          )}
          {view.edit && <Sample lines={view.edit.removedSample} sign="−" tone="text-rose-200/80" />}
          {view.edit && <Sample lines={view.edit.addedSample} sign="+" tone="text-emerald-200/85" />}
          {!view.edit && view.prompt && (
            <pre className={`${TEXT} whitespace-pre-wrap font-sans ${props.expanded ? "" : "line-clamp-6"}`}>{view.prompt}</pre>
          )}
        </>
      )}
    </ParsedResultBody>
  );
}

/* ─── self_tail / self_recap ─────────────────────────── */

export function SelfTailBody(props: ToolResultBodyProps) {
  const parse = useArgsParse(props.call, parseSelfTail);
  return (
    <ParsedResultBody {...props} parse={parse}
      notes={(view) => (view.total != null && view.total > view.messages.length ? [`Last ${view.messages.length} of ${groupedNumber(view.total)} messages.`] : [])}>
      {(view) => view.messages.length === 0 ? <Empty>No messages.</Empty> : (
        <ul className="min-w-0 space-y-0.5">
          {view.messages.map((message, index) => (
            <li key={index} className={ROW}>
              <div className={LINE}>
                {message.role === "assistant" && view.bot ? <BotSlug slug={view.bot} /> : <span className="font-medium text-white/70">{humanize(message.role)}</span>}
                <span className="ml-auto"><When at={message.at} /></span>
              </div>
              {/* TASK-3605: opened, each message is an excerpt with the rest on demand. */}
              {props.expanded
                ? <TextBlock text={message.content} preview={280} />
                : <p className={`${TEXT} whitespace-pre-wrap line-clamp-3`}>{message.content}</p>}
            </li>
          ))}
        </ul>
      )}
    </ParsedResultBody>
  );
}

export function SelfRecapBody(props: ToolResultBodyProps) {
  const parse = useArgsParse(props.call, parseSelfRecap);
  return (
    <ParsedResultBody {...props} parse={parse}>
      {(view) => <p className={`${TEXT} whitespace-pre-wrap ${props.expanded ? "" : "line-clamp-8"}`}>{view.recap}</p>}
    </ParsedResultBody>
  );
}
