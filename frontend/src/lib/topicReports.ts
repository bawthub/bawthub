/**
 * TASK-4073: a bot's daily topic report, as llm-bawt's /v1/topic-reports and
 * its `topic_report` events show it, and the words the page and chat share.
 */

import { failureShownByCaller } from "./backgroundRequest";

export type ReportState = "on" | "paused" | "stopped";
export type ReportStatus = "collecting" | "writing" | "written" | "headlines" | "nothing_new" | "no_sources";

export interface ReportItem {
  text: string;
  source: string;
  url: string;
  /** A development of something an earlier report told. */
  update?: boolean;
  /** Left out of an earlier report, and shown because nothing was new. */
  earlier?: boolean;
  /** In a short written report: a story the model didn't write up. */
  headline?: boolean;
}

export interface TopicReport {
  id: string;
  topic: string;
  label: string;
  noun: string;
  status: ReportStatus;
  slot: string;
  updated_at: string;
  items: ReportItem[];
  source_count: number;
  missing: string[];
  message_id: string | null;
  opened: boolean;
}

/** One bot's reports for the signed-in user. */
export interface ReportWatch {
  bot_id: string;
  topic: string;
  label: string;
  noun: string;
  state: ReportState;
  cadence: "daily" | "weekly";
  local_time: string;
  timezone: string;
  next_at: string | null;
  phone_declined: boolean;
  weekly_offered: boolean;
  /** No report before the current one. */
  first: boolean;
  report: TopicReport | null;
  previous: TopicReport | null;
}

export interface ReportChange {
  state?: ReportState;
  topic?: string;
  local_time?: string;
  timezone?: string;
  run_now?: boolean;
}

/** The topics to pick from, matching llm-bawt's `topic_reports.sources.TOPICS`. */
export const REPORT_TOPICS = [
  { id: "space", label: "Space", icon: "🚀", about: "Launches, missions and discoveries" },
  { id: "tech", label: "Tech", icon: "💻", about: "Products, companies and security" },
  { id: "sports", label: "Sports", icon: "🏆", about: "Results, fixtures and the big stories" },
  { id: "world", label: "World news", icon: "🌍", about: "The main stories from several outlets" },
] as const;

/** The ready-made topic that `text` names, as picked or typed. */
export const pickedTopic = (text: string) => {
  const said = text.trim().toLowerCase();
  return REPORT_TOPICS.find((topic) => said === topic.id || said === topic.label.toLowerCase());
};

/** The topic to send for what's in the box, or null when it says nothing yet. */
export const topicChoice = (text: string): string | null =>
  pickedTopic(text)?.id ?? (/[\p{L}\p{N}]/u.test(text) ? text.trim() : null);

/** What a typed topic finds right now, or why it can't be used. */
export type TopicCheck = { refused: string } | {
  topic: string;
  /** The topic as it was understood: "AI" for "AI news in the past 24 hours". */
  label: string;
  ready_made: boolean;
  answered?: boolean;
  count?: number;
};

/** The line under the topic box, before anyone waits a day to learn that a topic finds nothing. */
export function topicFindings(check: TopicCheck): string {
  if ("refused" in check) return check.refused;
  const { label, ready_made, answered, count = 0 } = check;
  if (ready_made) return `This is the ready-made ${label} report.`;
  if (!answered) return "Couldn’t find stories just now. You can still use this topic.";
  // A longer name would take a third line on a phone and move the buttons under it.
  const about = label.length <= 20 ? ` about “${label}”` : "";
  // The report also asks the bot which names to search for, so an empty check says little about it.
  if (count === 0) return `Nothing${about} in a quick look. Your report will search further.`;
  return `${count === 1 ? "One story" : `${count} stories`}${about} in the last 24 hours.`;
}

export const DEFAULT_REPORT_TIME = "07:00";
const REPORT_TIMES = ["06:00", "06:30", "07:00", "07:30", "08:00", "09:00", "12:00", "18:00"];

/** The times on offer, with a saved time that isn't one of them added in order. */
export function reportTimes(current: string = DEFAULT_REPORT_TIME): string[] {
  return REPORT_TIMES.includes(current) ? REPORT_TIMES : [...REPORT_TIMES, current].sort();
}

/** "07:00" as "7:00 AM". */
export function clockLabel(localTime: string): string {
  const [hour, minute] = localTime.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/** "America/New_York" as "Eastern time". */
export function zoneLabel(timeZone: string): string {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longGeneric" })
      .formatToParts(new Date()).find((part) => part.type === "timeZoneName")?.value;
    return name ? name.replace(/ Time$/, " time") : timeZone;
  } catch {
    return timeZone;
  }
}

/** Days since the epoch of the calendar day `at` falls on in `timeZone`. */
export function dayNumber(at: Date, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "numeric", day: "numeric",
  }).formatToParts(at).map((part) => [part.type, Number(part.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000;
}

export function clockAt(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" })
    .format(new Date(iso)).replace(/\s/g, " ");
}

/** "Thursday, December 24" */
export function dateLabel(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", month: "long", day: "numeric" }).format(new Date(iso));
}

/** "at 3:00 PM" today, "tomorrow at 7:00 AM", or "on Sunday at 7:00 AM", with the date from a week on. */
export function whenLabel(iso: string, timeZone: string, now: Date = new Date()): string {
  const days = dayNumber(new Date(iso), timeZone) - dayNumber(now, timeZone);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(new Date(iso));
  const day = days <= 0 ? "" : days === 1 ? "tomorrow " : days < 7 ? `on ${weekday} ` : `on ${dateLabel(iso, timeZone)}, `;
  return `${day}at ${clockAt(iso, timeZone)}`;
}

/** The next time a daily report is due, whatever an earlier retry is set to. */
export function nextDailyLabel(localTime: string, timeZone: string, now: Date = new Date()): string {
  const local = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(now);
  return `${local < localTime ? "today" : "tomorrow"} at ${clockLabel(localTime)}`;
}

export interface ReportLine { lead: string; strong: string; topic?: string; tail?: string }

/** The controls' one-line state. */
export function reportLine(watch: ReportWatch, now: Date = new Date()): ReportLine {
  if (watch.state === "paused") return { lead: "", strong: "Paused.", tail: " No reports until you resume." };
  if (watch.state === "stopped") return { lead: "", strong: "Stopped.", tail: " Past reports and tasks are still here." };
  // Between a failed try and its retry, next_at is the retry; the page says that one itself.
  if (watch.report?.status === "no_sources" && watch.cadence === "daily") {
    return { lead: "Daily report: ", strong: nextDailyLabel(watch.local_time, watch.timezone, now) };
  }
  if (!watch.next_at) return { lead: "", strong: "Next report: soon" };
  // A changed topic only shows in the report after the next run.
  const changed = !!watch.report && watch.report.topic !== watch.topic;
  return { lead: watch.cadence === "weekly" ? "Next weekly report: " : "Next report: ", strong: whenLabel(watch.next_at, watch.timezone, now), ...(changed ? { topic: watch.label } : {}) };
}

/** "AI news", and "world news" as it is. */
export const newsAbout = (noun: string): string => (/news$/i.test(noun) ? noun : `${noun} news`);

/** An earlier report by when it came: "today’s 7:00 AM report", "yesterday’s report", "Monday’s report". */
export function reportName(slot: string, timeZone: string, now: Date = new Date()): string {
  const days = dayNumber(now, timeZone) - dayNumber(new Date(slot), timeZone);
  if (days <= 0) return `today’s ${clockAt(slot, timeZone)} report`;
  if (days === 1) return "yesterday’s report";
  const [weekday, date] = dateLabel(slot, timeZone).split(", ");
  return days < 7 ? `${weekday}’s report` : `the ${date} report`;
}

/** The report with news that came earlier on the same day as the current one. */
function earlierThatDay({ report, previous, timezone }: ReportWatch): TopicReport | null {
  if (!report || !previous) return null;
  return dayNumber(new Date(report.slot), timezone) === dayNumber(new Date(previous.slot), timezone) ? previous : null;
}

/** The finished report has a story or a headline to read, as llm-bawt's `_TOLD` counts one. */
const toldNews = (report: TopicReport | null): boolean =>
  !!report?.items.length && ["written", "headlines", "nothing_new"].includes(report.status);

/** The start page offers reports on a phone once one has told something, until they say no. */
export const offersPhone = (watch: ReportWatch | null): boolean => !!watch && !watch.phone_declined && toldNews(watch.report);

/** "Nothing new in space today", or "Nothing else new" when an earlier report that day had news. */
export const nothingNew = (watch: ReportWatch): string =>
  `Nothing ${earlierThatDay(watch) ? "else " : ""}new in ${watch.report?.noun ?? watch.noun} today`;

/** Stories were found and the model picked none, so the report is their headlines. */
export const pickedNone = (report: TopicReport): boolean => report.status === "nothing_new" && report.items.length > 0 && !earlierLine(report);

/** Over headlines nobody wrote up: "Today’s space headlines are in", or "One headline about space", since a typed topic can be long. */
export const headlinesIn = (report: TopicReport, noun = ""): string => {
  if (report.items.length === 1) return noun ? `One headline about ${noun}` : "One headline is in";
  return `Today’s ${noun}${noun && " "}headlines are in`;
};

/** Over earlier stories on a day with nothing new. Their headlines may have shown while a report was being written. */
export function earlierLine(report: TopicReport): string | null {
  const count = report.items.filter((item) => item.earlier).length;
  return count ? `${count === 1 ? "One earlier story" : "A few earlier stories"} that didn’t make a report:` : null;
}

/** An empty search doesn't prove there was no news, so this only says none was found. */
export const noSourcesLine = (report: TopicReport): string =>
  report.source_count ? "I couldn’t get today’s news" : `I couldn’t find any ${newsAbout(report.noun)} just now`;

/** Over the headlines that fill a short written report. */
export function moreLine(items: ReportItem[]): string | null {
  const count = items.filter((item) => item.headline).length;
  return count ? `${count === 1 ? "One more headline" : "More headlines"}, not written up:` : null;
}

/** A written report this short, with nothing left to fill it, says that was all there was. */
export function fewLine(watch: ReportWatch): string | null {
  const told = watch.report?.status === "written" ? watch.report.items.length : 0;
  if (told < 1 || told > 2 || moreLine(watch.report!.items)) return null;
  // A ready-made topic's feeds reach further back than that.
  const span = pickedTopic(watch.report!.topic) ? "" : ` from the last ${watch.cadence === "weekly" ? "week" : "24 hours"}`;
  return `That’s all I found worth telling${span}.`;
}

const COUNTS = ["none", "one", "two", "three"];

/** "NASA's feed didn't answer today. This is from the other three." */
export function missingLine(report: TopicReport): string | null {
  const { missing } = report;
  const answered = report.source_count - missing.length;
  if (missing.length === 0 || answered <= 0) return null;
  const who = missing.length === 1 ? `${missing[0]}’s feed`
    : `The feeds of ${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}`;
  return `${who} didn’t answer today. This is from the other ${COUNTS[answered] ?? answered}.`;
}

/** Whether the first report is still on its way or a report is being made. */
export const isReportRunning = (report: TopicReport | null | undefined): boolean =>
  report?.status === "collecting" || report?.status === "writing";

/** The very first report hasn't come out yet, so the bot hasn't said hello. */
export const isFirstReportDue = (watch: ReportWatch): boolean =>
  watch.first && (watch.report ? isReportRunning(watch.report) : watch.state === "on");

export interface ReportHeading { title: string; subtitle: string }

/** The start page's title and the line under it. */
export function reportHeading(watch: ReportWatch, { bot, localModel }: { bot: string; localModel: boolean }): ReportHeading {
  const { report } = watch;
  const noun = report?.noun ?? watch.noun;
  const day = report ? `${dateLabel(report.slot, watch.timezone)}. ` : "";
  const first = watch.first;
  // A typed topic has no set list of sources, so it counts the ones its stories came from.
  const total = report?.source_count || new Set(report?.items.filter((item) => !item.earlier && !item.headline).map((item) => item.source)).size;
  const sources = report?.missing.length ? `${total - report.missing.length} of ${total} sources` : `${total} ${total === 1 ? "source" : "sources"}`;
  const headlines = (shown: TopicReport) => ({ title: headlinesIn(shown, noun), subtitle: `${day}From ${sources}, not written up.` });
  switch (report?.status) {
    case "written":
      return { title: first ? `Your first ${noun} report is in` : `Your ${noun} report`, subtitle: `${day}Written by ${bot} from ${sources}.` };
    case "headlines":
      return headlines(report);
    case "nothing_new":
      if (pickedNone(report)) return headlines(report);
      return { title: nothingNew(watch), subtitle: `${day}Checked ${total ? `${sources} ` : ""}at ${clockAt(report.updated_at, watch.timezone)}.` };
    case "no_sources": {
      if (first) return { title: "Your install is ready", subtitle: `${day}Your first ${noun} report is still to come.` };
      const earlier = earlierThatDay(watch);
      return { title: `Your ${noun} report`,
        subtitle: `${day}${earlier ? `An earlier report came at ${clockAt(earlier.slot, watch.timezone)}` : "Today’s report is still to come"}.` };
    }
    case "writing":
      return { title: `Your ${first ? "first " : ""}${noun} report is on its way`,
        subtitle: localModel ? "It’s being written on this computer, which can take a few minutes. You don’t need to wait here."
          : `${day}This usually takes a minute or two.` };
    default:
      return { title: `Your ${first ? "first " : ""}${noun} report is on its way`, subtitle: `${day}This usually takes a minute or two.` };
  }
}

// ---- requests ------------------------------------------------------------------

const path = (bot: string, user: string, rest = "") =>
  `/api/chat/proxy/v1/topic-reports/${encodeURIComponent(bot)}${rest}?user_id=${encodeURIComponent(user)}`;

async function reply(response: Response, failed: string): Promise<ReportWatch | null> {
  const body = await response.json().catch(() => null) as { report?: ReportWatch | null; detail?: unknown; error?: unknown } | null;
  if (!response.ok) {
    const detail = body?.detail ?? body?.error;
    throw new Error(typeof detail === "string" ? detail : failed);
  }
  return body?.report ?? null;
}

const json = (method: string, body: unknown): RequestInit => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

export async function checkTopic(topic: string, signal?: AbortSignal): Promise<TopicCheck> {
  const failed: TopicCheck = { topic, label: topic, ready_made: false, answered: false };
  try {
    const response = await fetch(`/api/chat/proxy/v1/topic-reports/topics/check?topic=${encodeURIComponent(topic)}`,
      failureShownByCaller({ cache: "no-store", signal }));
    const body = await response.json() as TopicCheck & { detail?: unknown };
    if (response.status === 422) return { refused: typeof body.detail === "string" ? body.detail : "That topic can’t be used." };
    return response.ok ? body : failed;
  } catch {
    return failed;
  }
}

export async function fetchReportWatch(bot: string, user: string): Promise<ReportWatch | null> {
  return reply(await fetch(path(bot, user), { cache: "no-store" }), "Couldn’t load your report.");
}

export async function changeReportWatch(bot: string, user: string, change: ReportChange): Promise<ReportWatch | null> {
  return reply(await fetch(path(bot, user), json("PUT", change)), "Couldn’t save that. Try again.");
}

export async function retryReport(bot: string, user: string): Promise<ReportWatch | null> {
  return reply(await fetch(path(bot, user, "/retry"), { method: "POST" }), "Couldn’t try again just now.");
}

export async function setPhoneDeclined(bot: string, user: string, declined: boolean): Promise<ReportWatch | null> {
  return reply(await fetch(path(bot, user, "/phone-offer"), json("PUT", { declined })), "Couldn’t save that. Try again.");
}

export async function markReportOpened(bot: string, user: string, reportId: string): Promise<void> {
  await fetch(path(bot, user, `/opened/${encodeURIComponent(reportId)}`), { method: "POST" });
}
