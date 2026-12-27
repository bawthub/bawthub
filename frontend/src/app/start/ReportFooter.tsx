"use client";

import ReportControls from "./ReportControls";
import { useReportWatch } from "./reportStore";
import { useStartPane } from "./startPane";

/** The report's controls, under the chat message that told it. The start page
 *  has its own, so they aren't here for the first report, nor while that page is open beside the chat. */
export default function ReportFooter({ bot, messageId }: { bot: string; messageId?: string }) {
  const watch = useReportWatch(bot);
  const onStartPage = useStartPane((state) => state.bot === bot);
  if (onStartPage || !messageId || !watch || watch.first || watch.report?.message_id !== messageId) return null;
  return <div className="mx-1 mt-2 rounded-xl border border-white/10 bg-white/[0.03] p-3"><ReportControls watch={watch} pickOnly /></div>;
}
