/** TASK-4073: the line on a phone's start page that leads to the bot's chat. */
import { failedLine, headlinesIn, NO_SOURCES_LINE, nothingNew, pickedNone, type ReportWatch } from "@/lib/topicReports";

export interface Hello { line: string; action: "Reply" | "Chat" }

export function helloLine(watch: ReportWatch | null, bot: string): Hello {
  const report = watch?.report;
  if (watch && (report || watch.state === "on")) {
    const noun = report?.noun ?? watch.noun;
    if (report?.waiting) return { line: "Your report is waiting.", action: "Chat" };
    switch (report?.status) {
      case "written": return { line: `Your ${watch.first ? "first " : ""}${noun} report is ready.`, action: "Reply" };
      case "headlines":
      case "nothing_new":
        return { line: report.status === "headlines" || pickedNone(report) ? `${headlinesIn(report)}.` : `${nothingNew(watch)}.`, action: "Reply" };
      case "no_sources": return { line: `${NO_SOURCES_LINE}.`, action: "Reply" };
      case "failed": return { line: `${failedLine(bot)}.`, action: "Chat" };
      case "writing": return { line: `${bot} is writing your report.`, action: "Chat" };
      default: return { line: `${bot} is collecting the news.`, action: "Chat" };
    }
  }
  return { line: `${bot} is here when you need a hand.`, action: "Reply" };
}
