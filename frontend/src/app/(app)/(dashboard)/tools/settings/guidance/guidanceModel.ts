/** Shapes of llm-bawt GET /v1/guidance (TASK-893 slice 5) and their display text. */

export type Evidence = (
  | { bot_id: string; message_id: string; unavailable: true }
  | { bot_id: string; message_id: string; unavailable: false; ts: number; text: string }
) & { new?: boolean };

export type ChangeKind = "added" | "reworded" | "retired" | "evidence_changed" | "changed" | "removed";

export type Change = {
  id: string;
  kind: ChangeKind;
  before: string | null;
  after: string | null;
  status_before: string | null;
  status_after: string | null;
  superseded_by: string | null;
  evidence: Evidence[];
  removed_evidence: Evidence[];
};

export type Proposal = {
  id: number;
  status: "pending" | "approved" | "rejected" | "stale";
  reason: string;
  proposed_by: string;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  base_version: number | null;
  changes: Change[];
};

export type Preference = { id: string; statement: string; status: "active" | "superseded" };

export type GuidanceView = {
  user_id: string;
  current: { version: number; row_id: number; mandate: string; preferences: Preference[] } | null;
  pending: Proposal[];
  history: Proposal[];
};

const LABELS: Record<ChangeKind, string> = {
  added: "New preference",
  reworded: "Reworded",
  retired: "Retire",
  evidence_changed: "Support changed for",
  changed: "Changed",
  removed: "Remove",
};

export function changeLabel(kind: ChangeKind): string {
  return LABELS[kind] ?? kind;
}

export function decisionMessage(status: string): string {
  if (status === "approved") return "Approved. Your preferences are updated.";
  if (status === "rejected") return "Rejected. Nothing changed.";
  if (status === "stale") return "Your preferences changed since this was suggested, so it was set aside. Nothing changed.";
  return `Result: ${status}`;
}
