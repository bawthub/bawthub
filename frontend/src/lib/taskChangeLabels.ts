import type { AgentActivity } from "@/lib/taskActivity";
import { TASK_STATUS_INFO, type TaskStatus } from "@/lib/taskStatuses";

/** TASK-1534: one plain line per task history event. Never renders bodies. */

const FIELD_LABELS: Record<string, string> = {
  title: "Title",
  description: "Description",
  outcome: "What changed",
  response: "Agent response",
  blockedReason: "Blocked reason",
  waitingReason: "Waiting reason",
  checkLinks: "Where to look",
  specArtifacts: "Design spec",
  priority: "Priority",
  projectId: "Project",
  planned: "Planned",
  modelId: "Model",
  waitingOn: "Waiting on",
};

function statusLabel(value: unknown): string {
  return typeof value === "string" ? TASK_STATUS_INFO[value as TaskStatus]?.label ?? value : "?";
}

function plain(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  const s = String(value);
  return /^[A-Z_]+$/.test(s) ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ") : s;
}

function changeLine(change: Record<string, unknown>): string | null {
  const field = typeof change.field === "string" ? change.field : null;
  if (!field) return null;
  if (field === "dependsOn") {
    const added = Array.isArray(change.added) ? change.added : [];
    const removed = Array.isArray(change.removed) ? change.removed : [];
    return [added.length ? `depends on ${added.join(", ")}` : "", removed.length ? `no longer on ${removed.join(", ")}` : ""]
      .filter(Boolean).join("; ");
  }
  if (field === "labels") {
    const names = (value: unknown) => (Array.isArray(value) ? value : []);
    const line = (list: unknown[], verb: string) => (list.length ? `label${list.length === 1 ? "" : "s"} ${verb}: ${list.join(", ")}` : "");
    return [line(names(change.added), "added"), line(names(change.removed), "removed")].filter(Boolean).join("; ");
  }
  if (field === "imageUrls") {
    const parts = [];
    if (Number(change.added)) parts.push(`${change.added} image${change.added === 1 ? "" : "s"} added`);
    if (Number(change.removed)) parts.push(`${change.removed} removed`);
    return parts.join(", ") || "images edited";
  }
  if (field === "position") return "reordered";
  const label = FIELD_LABELS[field] ?? field;
  if (field === "projectId") return change.to ? "moved to another project" : "removed from its project";
  if ("from" in change || "to" in change) return `${label} ${plain(change.from)} → ${plain(change.to)}`;
  return change.cleared ? `${label} cleared` : `${label} edited`;
}

export function describeTaskEvent(activity: Pick<AgentActivity, "type" | "meta">): string {
  const meta = (activity.meta ?? {}) as Record<string, unknown>;
  switch (activity.type) {
    case "task.created":
      return "Created";
    case "task.status_changed":
      return `${statusLabel(meta.from)} → ${statusLabel(meta.to)}`;
    case "task.assigned":
      return meta.botId ? `Assigned to ${meta.botId}` : "Unassigned";
    case "task.updated": {
      const changes = Array.isArray(meta.changes) ? meta.changes : [];
      const lines = changes.map((c) => (c && typeof c === "object" ? changeLine(c as Record<string, unknown>) : null)).filter(Boolean);
      if (lines.length === 0) return "Edited";
      const text = lines.join(", ");
      return text.charAt(0).toUpperCase() + text.slice(1);
    }
    case "task.archive_changed":
      return meta.to ? "Archived" : "Unarchived";
    case "task.focus_changed":
      return meta.to === null || meta.to === undefined ? "Left focus" : "Focus moved";
    case "task.dispatched":
      return "Dispatched";
    case "task.review_added":
      return `Review${meta.verdict ? `: ${plain(meta.verdict)}` : " added"}`;
    case "task.review_finding_resolved":
      return "Review finding resolved";
    case "step.status_changed":
      // TASK-2342: bulk step updates audit one {batch, count} event with no status.
      if (meta.batch) {
        const count = Number(meta.count) || 0;
        return count === 1 ? "1 step updated" : count > 1 ? `${count} steps updated` : "Steps updated";
      }
      return `Step ${typeof meta.title === "string" ? `“${meta.title}” ` : ""}${statusLabel(meta.to).toLowerCase()}`;
    case "step.created": {
      const count = Number(meta.count) || 1;
      return count === 1 ? "Step added" : `${count} steps added`;
    }
    case "step.updated":
      return Array.isArray(meta.fields) && meta.fields.length > 0
        ? `Step ${meta.fields.map((f) => (f === "filePath" ? "file path" : String(f))).join(", ")} edited`
        : "Step edited";
    case "step.deleted":
      return "Step removed";
    case "step.replaced_all":
      return "Steps replaced";
    // TASK-2700: the chain check's notes on a card with no next event.
    case "task_chain.break":
      return meta.owner ? `No next event; woke ${plain(meta.owner)}` : "No next event";
    case "task_chain.escalated":
      return meta.escalated_to ? `Still no next event; escalated to ${plain(meta.escalated_to)}` : "Still no next event; escalated";
    case "task_chain.restored":
      return "Next event restored";
    case "task_chain.event_wake":
      return `Woken by ${meta.kind === "restart" ? "a restart" : "a release"}`;
    default:
      return activity.type.replace(/^task\./, "").replace(/[._]/g, " ");
  }
}
