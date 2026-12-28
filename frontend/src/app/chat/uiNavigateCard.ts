/** TASK-2626: a `ui_navigate` tool call read as a link the chat can show. */
import type { ToolActivityCall } from "./activity/agentActivity";
import { isMcpStyleToolName, normalizeToolName } from "./toolPresentation";
import { asRecord, str, unwrapToolResult } from "./toolResults/parse";
import { routeOf, taskOf } from "./autopilot";
import { findNavigationDestination } from "@/lib/navigation/catalog";

export type UiNavigateOutcome = "navigated" | "offered" | "unconfirmed" | "no_client";

export type UiNavigateLink = {
  /** Page to open; empty for a task popup. */
  path: string;
  /** TASK-N or cuid whose popup opens over the current page (TASK-3705). */
  task: string | null;
  label: string;
  reason: string | null;
  botId: string | null;
  /** Null while the call runs or when it failed. */
  outcome: UiNavigateOutcome | null;
};

const OUTCOMES: readonly string[] = ["navigated", "offered", "unconfirmed", "no_client"];

export function isUiNavigateName(name: string): boolean {
  return isMcpStyleToolName(name) && normalizeToolName(name) === "ui_navigate";
}

export function pageLabel(path: string): string {
  const route = routeOf(path) ?? path;
  return findNavigationDestination(route)?.label ?? route;
}

/** The link a call asks for; null for another tool, a bad path, a page the app doesn't have or a refused call. */
export function uiNavigateLink(call: ToolActivityCall): UiNavigateLink | null {
  if (!isUiNavigateName(call.name) || call.error === true) return null;
  const args = asRecord(call.arguments) ?? {};
  const result = call.status === "completed"
    ? unwrapToolResult(call.result, (value) => {
      const row = asRecord(value);
      return row && ("outcome" in row || "error" in row) ? row : null;
    })
    : null;
  if (call.status === "completed" && (!result || str(result.error))) return null;
  const task = taskOf({ task: str(result?.task) ?? str(args.task) });
  const path = task ? "" : str(result?.path) ?? str(args.path)?.trim();
  if (!task && (!path || !routeOf(path))) return null;
  const outcome = str(result?.outcome);
  if (outcome === "no_page") return null;
  return {
    path: path ?? "",
    task,
    label: task ?? pageLabel(path ?? ""),
    reason: str(result?.reason) ?? str(args.reason) ?? null,
    botId: str(args.bot_id)?.toLowerCase() ?? null,
    outcome: outcome && OUTCOMES.includes(outcome) ? (outcome as UiNavigateOutcome) : null,
  };
}
