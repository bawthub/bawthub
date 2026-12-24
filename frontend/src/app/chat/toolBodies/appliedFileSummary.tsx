"use client";
import { diffLines } from "diff";
import { type ToolActivityCall, toolCallFailed } from "../activity/agentActivity";
import { asRecord, str } from "../toolMeta";
import { normalizeToolName } from "../toolPresentation";

/** Compute lines added/removed from an old→new string replacement. */
export function computeDiffStats(oldValue: string, newValue: string): { added: number; removed: number } {
  const changes = diffLines(oldValue, newValue);
  let added = 0;
  let removed = 0;
  for (const ch of changes) {
    const lineCount = ch.value.replace(/\n$/, "").split("\n").length;
    if (ch.added) added += lineCount;
    else if (ch.removed) removed += lineCount;
  }
  return { added, removed };
}

/** Small +N / −N chips for edit cards. */
export function DiffStatChips({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null;
  return (
    <>
      {added > 0 && (
        <span className="rounded border border-emerald-400/30 bg-emerald-500/12 px-1.5 py-0.5 text-caption font-semibold tabular-nums text-emerald-300">
          +{added}
        </span>
      )}
      {removed > 0 && (
        <span className="rounded border border-rose-400/30 bg-rose-500/12 px-1.5 py-0.5 text-caption font-semibold tabular-nums text-rose-300">
          −{removed}
        </span>
      )}
    </>
  );
}

/**
 * TASK-2051: what an Edit/MultiEdit card can honestly say about its change.
 * Uses only the existing status/error sensing, never the result wording.
 * - applied: completed, non-failed, with a recorded result
 * - pending: still running, so the diff is what's about to happen
 * - unapplied: failed, interrupted or no result; the response stays prominent
 */
export type EditOutcome = "applied" | "pending" | "unapplied";

export function editOutcome(call: ToolActivityCall): EditOutcome {
  if (call.status === "pending") return "pending";
  if (call.status === "completed" && !toolCallFailed(call) && call.result != null && str(call.result) !== "") return "applied";
  return "unapplied";
}

export function multiEditStats(edits: unknown[]): { added: number; removed: number } {
  let added = 0, removed = 0;
  for (const edit of edits) {
    const rec = asRecord(edit);
    if (!rec) continue;
    const s = computeDiffStats(str(rec.old_string), str(rec.new_string));
    added += s.added;
    removed += s.removed;
  }
  return { added, removed };
}

/** Last path segment (either separator); the whole string when there is none. */
export function fileBasename(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i < 0 ? path : path.slice(i + 1) || path;
}

/** The file an Edit/MultiEdit/Write is changing or changed; empty for other tools and unapplied changes. */
export function changedFilePath(call: ToolActivityCall): string {
  const name = normalizeToolName(call.name);
  if (name !== "Edit" && name !== "MultiEdit" && name !== "Write") return "";
  return editOutcome(call) === "unapplied" ? "" : str(asRecord(call.arguments)?.file_path);
}

export type AppliedFileSummary = { filePath: string; added: number; removed: number };

/**
 * Header summary (file + ±counts) for an applied Edit/MultiEdit/Write, so the
 * card title names the change. Null for any other tool or outcome: failed and
 * running cards keep their existing header.
 */
export function appliedFileSummary(call: ToolActivityCall): AppliedFileSummary | null {
  const name = normalizeToolName(call.name);
  if (name !== "Edit" && name !== "MultiEdit" && name !== "Write") return null;
  if (editOutcome(call) !== "applied") return null;
  const args = asRecord(call.arguments);
  const filePath = str(args?.file_path);
  if (!filePath) return null;
  if (name === "Write") {
    const content = str(args?.content);
    return { filePath, added: content ? content.split("\n").length : 0, removed: 0 };
  }
  if (name === "MultiEdit") {
    return { filePath, ...multiEditStats(Array.isArray(args?.edits) ? args.edits : []) };
  }
  return { filePath, ...computeDiffStats(str(args?.old_string), str(args?.new_string)) };
}
