import { priorityOrder, TASK_PRIORITIES, type TaskPriority } from "@/lib/taskStatuses";

type PriorityLook = { label: string; shortLabel: string; badge: string; text: string };

const PRIORITY_LOOK: Record<TaskPriority, PriorityLook> = {
  URGENT: { label: "Urgent", shortLabel: "Urgent", badge: "border-red-400/40 bg-red-400/15 text-red-300", text: "text-red-300" },
  HIGH: { label: "High", shortLabel: "High", badge: "border-orange-400/40 bg-orange-400/15 text-orange-300", text: "text-orange-300" },
  MEDIUM: { label: "Medium", shortLabel: "Med", badge: "border-blue-400/30 bg-blue-400/10 text-blue-300", text: "text-blue-300" },
  LOW: { label: "Low", shortLabel: "Low", badge: "border-white/15 bg-white/5 text-white/60", text: "text-white/60" },
  NONE: { label: "None", shortLabel: "—", badge: "border-white/10 bg-white/[0.03] text-white/40", text: "text-white/40" },
};

/** Shared presentation for task priority controls and badges; the sort order is lib/taskStatuses'. */
export const PRIORITY_META = Object.fromEntries(
  TASK_PRIORITIES.map((p) => [p, { ...PRIORITY_LOOK[p], order: priorityOrder(p) }]),
) as Record<TaskPriority, PriorityLook & { order: number }>;

export const PRIORITIES = (Object.keys(PRIORITY_META) as TaskPriority[]).sort(
  (a, b) => PRIORITY_META[a].order - PRIORITY_META[b].order,
);

export const PRIORITY_OPTIONS = PRIORITIES.map((value) => ({ value, label: PRIORITY_META[value].label }));
export const PRIORITY_FILTER_OPTIONS = [
  { value: "all", label: "Any priority" },
  ...PRIORITIES.map((value) => ({ value, label: value === "NONE" ? "No priority" : PRIORITY_META[value].label })),
];
