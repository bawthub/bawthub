"use client";

/**
 * TASK-3260: the generic result as labelled fields, for cards that open in
 * Medium. A tool without its own renderer still reads as words: each key
 * becomes a label, long text reads as prose, lists become rows. The exact
 * JSON stays under Raw, and Full keeps the inspectable tree.
 */

import React from "react";
import { TEXT } from "./ResultBodyParts";

const MAX_DEPTH = 3;
const MAX_ITEMS = 20;

/** `session_id` → "Session id", `createdAt` → "Created at". */
export function fieldLabel(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

const isScalar = (value: unknown) => value === null || typeof value !== "object";

function Fields({ record, depth }: { record: Record<string, unknown>; depth: number }) {
  const entries = Object.entries(record);
  if (entries.length === 0) return <p className="text-caption text-white/50">Empty</p>;
  return (
    <dl className="min-w-0 space-y-1">
      {entries.map(([key, value]) => (
        <div key={key} className="min-w-0">
          <dt className="text-caption text-white/65">{fieldLabel(key)}</dt>
          <dd className="min-w-0"><ReadableValue value={value} depth={depth + 1} /></dd>
        </div>
      ))}
    </dl>
  );
}

export function ReadableValue({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (isScalar(value)) {
    return <p className={`${TEXT} whitespace-pre-wrap`}>{scalarText(value)}</p>;
  }
  if (depth >= MAX_DEPTH) {
    return <p className={`${TEXT} line-clamp-3 text-white/60`}>{JSON.stringify(value)}</p>;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return <p className="text-caption text-white/50">None</p>;
    if (value.every(isScalar)) return <p className={TEXT}>{value.map(scalarText).join(", ")}</p>;
    const shown = value.slice(0, MAX_ITEMS);
    return (
      <ol className="min-w-0 space-y-1">
        {shown.map((item, index) => (
          <li key={index} className="min-w-0 border-l border-white/[0.08] pl-1.5">
            <ReadableValue value={item} depth={depth + 1} />
          </li>
        ))}
        {value.length > shown.length && (
          <li className="text-caption text-white/40">{value.length - shown.length} more under Raw</li>
        )}
      </ol>
    );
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
