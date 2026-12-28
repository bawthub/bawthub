/** TASK-4073: the line on a phone's start page that leads to the bot's chat. */
import { headlinesIn, noSourcesLine, nothingNew, pickedNone, type ReportWatch } from "@/lib/topicReports";

export interface Hello { line: string; action: "Reply" | "Chat" }

export function helloLine(watch: ReportWatch | null, bot: string): Hello {
  const report = watch?.report;
  if (watch && (report || watch.state === "on")) {
    const noun = report?.noun ?? watch.noun;
    switch (report?.status) {
      case "written": return { line: watch.first ? `Hi, I’m ${bot}. Your first ${noun} report is ready.` : `Your ${noun} report is ready.`, action: "Reply" };
      case "headlines":
      case "nothing_new":
        return { line: report.status === "headlines" || pickedNone(report) ? `${headlinesIn(report)}.` : `${nothingNew(watch)}.`, action: "Reply" };
      case "no_sources": return { line: `${noSourcesLine(report)}.`, action: "Reply" };
      case "writing": return { line: `${bot} is writing your report.`, action: "Chat" };
      default: return { line: `${bot} is collecting the news.`, action: "Chat" };
    }
  }
  return { line: `Hi, I’m ${bot}. I’m here when you need me.`, action: "Reply" };
}
