"use client";

/**
 * TASK-3260: the generic result as labelled fields, for cards that open in
 * Medium. A tool without its own renderer still reads as words. The exact
 * JSON stays under Raw, and Full keeps the inspectable tree.
 *
 * TASK-3605: fields flow across the width. Short values sit side by side as
 * muted label + bright value pairs that wrap together; long text, nested
 * records and lists follow as their own blocks. Empty values, internal
 * identifiers and repeated values are left to Raw, and lists show their first
 * rows with one "Show N more".
 */

import React from "react";
import { TEXT } from "./ResultBodyParts";
import { TOOL_DISCLOSURE_TARGET } from "../toolCardSpacing";
import { ResultFold, useShowAll, useToolFullView } from "../toolFullView";

const MAX_DEPTH = 4;
/** Rows of a list shown before "Show N more". */
const LIST_ROWS = 6;
/** A string longer than this, or with a line break, reads as a text block. */
const INLINE_MAX = 64;
/** Characters of a text block shown before "Show all". */
const TEXT_PREVIEW = 360;

/** `session_id` → "Session id", `createdAt` → "Created at". */
export function fieldLabel(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CUID = /^c[a-z0-9]{20,}$/;
const LONG_HEX = /^(?:[a-z]+[-_])*[0-9a-f]{20,}$/i;
const ID_KEY = /(?:^|_)(?:id|ids|hash|key|sha)$|[a-z](?:Id|Ids|Hash|Key)$|^(?:turn|session|delivery)_/;

/** An internal identifier: a UUID, cuid, long hash or `delivery-<hex>`
 * under an id/hash/key field. People never read these; Raw keeps them. */
export function isInternalId(key: string, value: unknown): boolean {
  if (typeof value !== "string") return false;
  const text = value.trim();
  if (UUID.test(text) || CUID.test(text)) return true;
  return ID_KEY.test(key) && LONG_HEX.test(text);
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as object).length === 0;
  return false;
}

/** A JSON object or array stored as a string (a config's schema) reads as its value. */
function decoded(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!(text.startsWith("{") && text.endsWith("}")) && !(text.startsWith("[") && text.endsWith("]"))) return value;
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" && ISO_TIME.test(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    }
  }
  return String(value);
}

const isScalar = (value: unknown) => value === null || typeof value !== "object";
const isInline = (value: unknown): boolean => {
  if (typeof value === "string") return value.length <= INLINE_MAX && !value.includes("\n");
  if (Array.isArray(value)) return value.length > 0 && value.length <= 12 && value.every((item) => isScalar(item) && isInline(item));
  return isScalar(value);
};

/** The fields worth reading: no empties, no internal IDs, no value already
 * shown under another key (`id` and `job_id` holding the same hash). */
function visibleEntries(record: Record<string, unknown>): [string, unknown][] {
  const seen = new Set<string>();
  const out: [string, unknown][] = [];
  for (const [key, raw] of Object.entries(record)) {
    const value = decoded(raw);
    if (isEmpty(value) || isInternalId(key, value)) continue;
    // The card's status icon already says it worked.
    if ((key === "ok" || key === "success") && value === true) continue;
    if (isScalar(value)) {
      const text = String(value);
      if (text.length >= 8 && seen.has(text)) continue;
      seen.add(text);
    }
    out.push([key, value]);
  }
  return out;
}

/** Muted label + bright value pairs on one wrapping baseline row. */
export function FieldPairs({ pairs, className = "" }: { pairs: [string, React.ReactNode][]; className?: string }) {
  if (pairs.length === 0) return null;
  return (
    <dl className={`flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-1 ${className}`}>
      {pairs.map(([label, value]) => <Pair key={label} label={label} value={value} />)}
    </dl>
  );
}

function Pair({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="inline-flex min-w-0 max-w-full items-baseline gap-1">
      <dt className="shrink-0 text-caption text-white/50">{label}</dt>
      <dd className={`min-w-0 ${TEXT}`}>{value}</dd>
    </div>
  );
}

export function ShowMore({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={(event) => { event.stopPropagation(); onClick(); }}
      className={`${TOOL_DISCLOSURE_TARGET} rounded px-1 text-caption text-cyan-300/80 hover:text-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60`}
    >
      {label}
    </button>
  );
}

/** Long text: the first few lines, the rest on demand. */
export function TextBlock({ text, mono = false, preview = TEXT_PREVIEW, className = "" }: {
  text: string; mono?: boolean; preview?: number; className?: string;
}) {
  const { all, fixed, toggle } = useShowAll();
  const long = text.length > preview;
  const shown = long && !all ? `${text.slice(0, preview).trimEnd()}…` : text;
  return (
    <div className="min-w-0">
      <p className={`${TEXT} whitespace-pre-wrap ${mono ? "font-mono text-white/75" : ""} ${className}`}>{shown}</p>
      {long && !fixed && <ShowMore label={all ? "Show less" : `Show all (${text.length.toLocaleString()} characters)`} onClick={toggle} />}
    </div>
  );
}

function inlineValue(value: unknown): string {
  return Array.isArray(value) ? value.map(scalarText).join(", ") : scalarText(value);
}

/** Reference material a bot asked for alongside the result (a tag catalog,
 * a JSON schema, defaults, a script) starts folded. */
const REFERENCE_WORDS = new Set(["catalog", "schema", "defaults", "script", "instructions", "notice"]);
const isReferenceKey = (key: string) =>
  key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_\s-]+/).some((word) => REFERENCE_WORDS.has(word));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** `{name: {fields}}` maps (a catalog keyed by name) read as one row per name. */
const isKeyedRows = (value: unknown) =>
  isRecord(value) && Object.keys(value).length > 1 && Object.values(value).every(isRecord);

function count(value: unknown): number | null {
  if (Array.isArray(value)) return value.length;
  return isKeyedRows(value) ? Object.keys(value as object).length : null;
}

function KeyedRows({ record, depth }: { record: Record<string, unknown>; depth: number }) {
  const { all, fixed, toggle } = useShowAll();
  const entries = Object.entries(record);
  const shown = all ? entries : entries.slice(0, LIST_ROWS);
  return (
    <ol className="min-w-0 space-y-1">
      {shown.map(([name, value]) => (
        <li key={name} className="min-w-0 border-l border-white/[0.08] pl-1.5">
          <NamedRow name={name} record={value as Record<string, unknown>} depth={depth + 1} />
        </li>
      ))}
      {!fixed && entries.length > LIST_ROWS && (
        <li><ShowMore label={all ? "Show fewer" : `Show ${entries.length - LIST_ROWS} more`} onClick={toggle} /></li>
      )}
    </ol>
  );
}

function Fields({ record, depth }: { record: Record<string, unknown>; depth: number }) {
  const entries = visibleEntries(record);
  if (entries.length === 0) return <p className="text-caption text-white/50">Nothing to show; see Raw</p>;
  const inline = entries.filter(([, value]) => isInline(value));
  const blocks = entries.filter(([, value]) => !isInline(value));
  return (
    <div className="min-w-0 space-y-1.5">
      <FieldPairs pairs={inline.map(([key, value]) => [fieldLabel(key), inlineValue(value)])} />
      {blocks.map(([key, value]) => {
        const size = count(value);
        const heading = (
          <>
            {fieldLabel(key)}
            {size !== null && <span className="ml-1 tabular-nums text-white/35">{size}</span>}
          </>
        );
        const body = isKeyedRows(value)
          ? <KeyedRows record={value as Record<string, unknown>} depth={depth + 1} />
          : <ReadableValue value={value} depth={depth + 1} />;
        if (isReferenceKey(key)) {
          return (
            <ResultFold key={key}>
              <summary className={`${TOOL_DISCLOSURE_TARGET} flex cursor-pointer list-none items-center gap-1 text-caption text-white/50 hover:text-white/75 [&::-webkit-details-marker]:hidden`}>
                <span aria-hidden className="transition-transform group-open:rotate-90">›</span>{heading}
              </summary>
              {body}
            </ResultFold>
          );
        }
        return (
          <section key={key} className="min-w-0">
            <h4 className="text-caption text-white/50">{heading}</h4>
            {body}
          </section>
        );
      })}
    </div>
  );
}

const NAME_KEYS = ["label", "name", "title", "slug"];

/** The field that names a list row (`label`, `name`, ...), when there is one. */
function rowName(item: unknown): [string, string] | null {
  if (!isRecord(item)) return null;
  for (const key of NAME_KEYS) {
    const value = item[key];
    if (typeof value === "string" && value.trim() && value.length <= INLINE_MAX) return [key, value];
  }
  return null;
}

function omit(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const rest = { ...record };
  delete rest[key];
  return rest;
}

/** One row: its name in bright text, then its short facts on the same line. */
function NamedRow({ name, record, depth }: { name: string; record: Record<string, unknown>; depth: number }) {
  const full = useToolFullView();
  const fields = visibleEntries(record);
  const inline = fields.filter(([, item]) => isInline(item));
  const text = fields.filter(([, item]) => typeof item === "string" && !isInline(item));
  const nested = fields.filter(([, item]) => !isInline(item) && typeof item !== "string");
  return (
    <>
      <dl className="flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-1">
        <dt className={`${TEXT} font-medium`}>{name}</dt>
        {inline.map(([key, item]) => <Pair key={key} label={fieldLabel(key)} value={inlineValue(item)} />)}
      </dl>
      {text.map(([key, item]) => (
        <p key={key} className={`${TEXT} text-white/70 ${full ? "whitespace-pre-wrap" : "line-clamp-2"}`} title={String(item)}>{String(item)}</p>
      ))}
      {nested.length > 0 && <Fields record={Object.fromEntries(nested)} depth={depth + 1} />}
    </>
  );
}

function ListRows({ items, depth }: { items: unknown[]; depth: number }) {
  const { all, fixed, toggle } = useShowAll();
  const shown = all ? items : items.slice(0, LIST_ROWS);
  return (
    <ol className="min-w-0 space-y-1">
      {shown.map((item, index) => {
        const name = rowName(item);
        return (
          <li key={index} className="min-w-0 border-l border-white/[0.08] pl-1.5">
            {name
              ? <NamedRow name={name[1]} record={omit(item as Record<string, unknown>, name[0])} depth={depth + 1} />
              : <ReadableValue value={item} depth={depth + 1} />}
          </li>
        );
      })}
      {!fixed && items.length > LIST_ROWS && (
        <li><ShowMore label={all ? "Show fewer" : `Show ${items.length - LIST_ROWS} more`} onClick={toggle} /></li>
      )}
    </ol>
  );
}

export function ReadableValue({ value: raw, depth = 0 }: { value: unknown; depth?: number }) {
  const full = useToolFullView();
  const value = decoded(raw);
  if (typeof value === "string" && !isInline(value)) return <TextBlock text={value} />;
  if (isScalar(value)) return <p className={`${TEXT} whitespace-pre-wrap`}>{scalarText(value)}</p>;
  if (depth >= MAX_DEPTH) {
    if (isRecord(value) && Object.values(value).every((item) => isScalar(item))) {
      const pairs = visibleEntries(value).map(([key, item]) => [fieldLabel(key), scalarText(item)] as [string, React.ReactNode]);
      return pairs.length ? <FieldPairs pairs={pairs} /> : null;
    }
    return <p className={`${TEXT} text-white/60 ${full ? "" : "line-clamp-3"}`}>{JSON.stringify(value)}</p>;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return <p className="text-caption text-white/50">None</p>;
    if (value.every(isScalar)) {
      return (
        <ul className="flex min-w-0 flex-wrap gap-1">
          {value.map((item, index) => (
            <li key={index} className="min-w-0 max-w-full rounded border border-white/10 bg-white/[0.04] px-1.5 text-caption text-white/80 [overflow-wrap:anywhere]">{scalarText(item)}</li>
          ))}
        </ul>
      );
    }
    return <ListRows items={value} depth={depth} />;
  }
  return <Fields record={value as Record<string, unknown>} depth={depth} />;
}

/** Top-level readable result, clipped like the other Medium bodies. */
export function ReadableFieldsResult({ value, expanded = false }: { value: unknown; expanded?: boolean }) {
  return (
    <div data-readable-fields="1" className="min-w-0 overflow-y-auto scrollbar-hide py-0.5" style={expanded ? undefined : { maxHeight: "30vh" }}>
      <ReadableValue value={value} />
    </div>
  );
}
