/**
 * TASK-4073: setup's last step. The person picks what their first bot watches
 * for them, or "Nothing yet", and when the daily report comes.
 */
import { DEFAULT_REPORT_TIME, topicChoice, zoneLabel } from "@/lib/topicReports";
import { viewerTimeZone } from "@/lib/viewerTimeZone";

/** The choice as setup's create requests carry it. A null topic is "Nothing yet". */
export interface FirstJob {
  topic: string | null;
  local_time: string;
  timezone: string;
}

/** The step while a choice is made: `topic` is what the box says, undefined before anything is. */
export type FirstJobDraft = Omit<FirstJob, "topic"> & { topic?: string | null };

export const FIRST_JOB_STORAGE_KEY = "bawthub-setup-first-job";
export const FIRST_JOB_BLOCKER = "Type or pick a topic, or choose Nothing yet.";

const isTopic = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && value.length <= 200 && !!topicChoice(value));

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** A stored choice, keeping only the parts that still make sense. */
export function cleanFirstJob(raw: unknown): FirstJobDraft {
  const { topic, local_time, timezone } = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    ...(isTopic(topic) ? { topic } : {}),
    local_time: typeof local_time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(local_time) ? local_time : DEFAULT_REPORT_TIME,
    timezone: isTimeZone(timezone) ? timezone : viewerTimeZone(),
  };
}

/** The choice once one is made. */
export function chosenFirstJob(draft: FirstJobDraft): FirstJob | null {
  const { topic, local_time, timezone } = draft;
  const choice = topic ? topicChoice(topic) : topic;
  return choice === undefined || (choice === null && topic !== null) ? null : { topic: choice, local_time, timezone };
}

export function readFirstJob(storage: Pick<Storage, "getItem">): FirstJobDraft {
  try {
    return cleanFirstJob(JSON.parse(storage.getItem(FIRST_JOB_STORAGE_KEY) ?? "null"));
  } catch {
    return cleanFirstJob(null);
  }
}

const COMMON_ZONES = [
  "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage",
  "Pacific/Honolulu", "America/Sao_Paulo", "Europe/London", "Europe/Paris", "Europe/Athens", "Africa/Johannesburg",
  "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland",
];

/** The zones on offer: the common ones, and the current one when it isn't among them. */
export function reportZones(current: string): { id: string; label: string }[] {
  const ids = COMMON_ZONES.includes(current) ? COMMON_ZONES : [current, ...COMMON_ZONES];
  return ids.map((id) => {
    const name = zoneLabel(id);
    const city = id.split("/").at(-1)!.replace(/_/g, " ");
    return { id, label: name === id || name === city ? name : `${name} (${city})` };
  });
}

/** What a report costs, for the model that will write it. Null while that isn't known. */
export function reportCostLine(use: { report: string } | null): string {
  return [use?.report, "Pause, change or stop it any time."].filter(Boolean).join(" ");
}
