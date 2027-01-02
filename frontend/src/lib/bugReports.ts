/**
 * TASK-4919: a bug report a bot drafted for the person it talks to. Nothing leaves this install
 * until that person presses Send in the popup, which shows the whole request first.
 */
import { ApiError, failureText, requestJson } from "./apiClient";
import { failureShownByCaller } from "./backgroundRequest";

/** What a report says about this install (`GET /api/bug-reports/host`). */
export interface ReportHost {
  version: string;
  /** System and processor: "linux-x64". */
  platform: string;
  install: string;
}

/** The parts a person can edit, and how long each may be. As in llm-bawt's bug_reports/clean.py. */
export const REPORT_LIMITS = { title: 120, asked: 1000, happened: 2000, expected: 1000, error: 1500 } as const;
export type ReportField = keyof typeof REPORT_LIMITS;
export type ReportText = Record<ReportField, string>;
export const REPORT_FIELDS = Object.keys(REPORT_LIMITS) as ReportField[];
/** Everything but the error, which not every bug has. */
const NEEDED: readonly ReportField[] = ["title", "asked", "happened", "expected"];

/** `unsure`: sent, but nobody heard back yet. */
export type ReportState = "draft" | "declined" | "unsure" | "sent";
const STATES: readonly unknown[] = ["draft", "declined", "unsure", "sent"] satisfies ReportState[];

export interface BugReport extends ReportText {
  receipt: string;
  bot_id: string;
  state: ReportState;
  /** Exactly what was sent. While it is set on an unsent report, only this same text can go again. */
  sent_body: string | null;
  known_state: string | null;
  fixed_in: string | null;
  url: string;
  headers: Record<string, string>;
}

/** Where one report is now, from the `bug_report_changed` event. */
export interface BugReportChange {
  receipt: string;
  botId: string;
  userId: string;
  title: string;
  state: ReportState;
  /** As in BugReport: another window may have sent a text this one never had. */
  sentBody: string | null;
  /** A bot has just written it. */
  isNew: boolean;
}

export function parseBugReportChange(raw: unknown): BugReportChange | null {
  const value = raw as Record<string, unknown> | null;
  if (!value || typeof value.receipt !== "string" || typeof value.bot_id !== "string" || typeof value.user_id !== "string"
    || !STATES.includes(value.state)) return null;
  return {
    receipt: value.receipt, botId: value.bot_id, userId: value.user_id, state: value.state as ReportState,
    sentBody: typeof value.sent_body === "string" ? value.sent_body : null,
    title: typeof value.title === "string" ? value.title : "", isNew: value.new === true,
  };
}

/** The text of a report already sent, or null when it can't be read. */
export function readReportBody(body: string | null | undefined): (ReportText & ReportHost) | null {
  try {
    const value = JSON.parse(body ?? "null") as Record<string, unknown> | null;
    if (!value || typeof value !== "object") return null;
    const text = (name: string) => typeof value[name] === "string" ? value[name] : "";
    return {
      title: text("title"), asked: text("asked"), happened: text("happened"), expected: text("expected"), error: text("error"),
      version: text("version"), platform: text("platform"), install: text("install"),
    };
  } catch {
    return null;
  }
}

/** What the report says: what was sent if anything was, else the draft. */
export function reportText(report: BugReport): ReportText {
  return readReportBody(report.sent_body) ?? report;
}

/** The exact text sent. llm-bawt and the service both refuse the same report written any other way. */
export function reportBody(receipt: string, text: ReportText, host: ReportHost): string {
  return JSON.stringify({
    format: 1, receipt, title: text.title.trim(), asked: text.asked.trim(), happened: text.happened.trim(),
    expected: text.expected.trim(), error: text.error.trim(),
    version: host.version, platform: host.platform, install: host.install,
  }, null, 2);
}

export const reportReady = (text: ReportText): boolean => NEEDED.every((name) => text[name].trim() !== "");

/** The whole request as it goes out. */
export function rawRequest(report: Pick<BugReport, "url" | "headers">, body: string): string {
  const headers = { ...report.headers, "Content-Length": String(new TextEncoder().encode(body).length) };
  return `POST ${report.url}\n${Object.entries(headers).map(([name, value]) => `${name}: ${value}`).join("\n")}\n\n${body}`;
}

const SYSTEMS: Record<string, string> = { linux: "Linux", mac: "macOS", windows: "Windows" };
/** "linux-x64" as "Linux". */
export function systemName(platform: string): string {
  const system = platform.split("-")[0];
  return SYSTEMS[system] ?? system;
}

const DRAFTS = "/api/chat/proxy/v1/bug-reports";
const path = (receipt: string, rest = "") => `${DRAFTS}/${encodeURIComponent(receipt)}${rest}`;

// Not `api()`: it reads the draft's own `error` field as a failure.
export const fetchBugReport = (receipt: string, signal?: AbortSignal) =>
  requestJson<BugReport>(path(receipt), failureShownByCaller({ signal }), "Couldn't load this report");
export const fetchReportHost = (signal?: AbortSignal) =>
  requestJson<ReportHost>("/api/bug-reports/host", failureShownByCaller({ signal }), "Couldn't read this install's version");
export const sendBugReport = (receipt: string, body: string) =>
  requestJson<{ state: "sent" | "unsure" }>(path(receipt, "/send"), failureShownByCaller({ method: "POST", body: JSON.stringify({ body }) }), "Couldn't send this report");
export const declineBugReport = (receipt: string) =>
  requestJson<{ state: "declined" }>(path(receipt, "/decline"), failureShownByCaller({ method: "POST" }), "Couldn't save that");

const NAMES: Record<ReportField, string> = {
  title: "The title", asked: "What you asked for", happened: "What happened", expected: "What should happen", error: "The error",
};
const field = (detail: unknown): string => {
  const name = (detail as { field?: unknown } | null)?.field;
  return typeof name === "string" && name in NAMES ? NAMES[name as ReportField] : "The report";
};

/** Why a send didn't happen, and what to do. The draft is always kept. */
export function sendProblem(error: unknown): string {
  if (!(error instanceof ApiError)) return failureText(error) ?? "Couldn't send this report. Try again.";
  switch (error.code) {
    case "closed": return "The team isn't taking new reports right now. Your draft is kept.";
    case "blocked": return "The team has blocked reports from this install or network.";
    case "daily_limit": return "The daily limit for this install or network is reached. Try again tomorrow.";
    case "try_later": return "Too many tries in a row. Wait a minute, then try again.";
    case "full": return "The team has all the reports it can take today. Try again tomorrow.";
    case "unreachable": return "Couldn't reach the report service. Nothing was sent. Try again.";
    case "invalid_report": case "invalid": return "The report service can't take this text. Change it, then try again.";
    case "receipt_taken": return "The report service already has another report with this receipt.";
    case "already_sent": return "This report was already sent.";
    case "already_unsure": return "This report was already sent. BawtHub is finding out whether it arrived.";
    case "already_tried": return "An earlier try may still arrive, so only its text can go again.";
    case "not_found": return "This report isn't on this install any more.";
    case "missing": return `${field(error.detail)} is empty.`;
    case "too_long": return `${field(error.detail)} is too long.`;
    default: return error.message;
  }
}

/** The text with private details taken out, when llm-bawt found some in what was about to go. */
export function cleanedText(error: unknown): ReportText | null {
  if (!(error instanceof ApiError) || error.code !== "cleaned") return null;
  const fields = (error.detail as { fields?: Record<string, unknown> } | null)?.fields;
  if (!fields || REPORT_FIELDS.some((name) => typeof fields[name] !== "string")) return null;
  return Object.fromEntries(REPORT_FIELDS.map((name) => [name, fields[name]])) as ReportText;
}
