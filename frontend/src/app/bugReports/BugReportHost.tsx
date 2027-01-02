"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import dynamic from "@/lib/lazyImport";
import { onAppEvent } from "@/lib/appEvents";
import { parseBugReportChange } from "@/lib/bugReports";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { LoadingPopup } from "@/lib/ui/LoadingPopup";
import { BUG_REPORT_KEY, patchBugReport, useBugReportStore } from "./useBugReport";

const BugReportPopup = dynamic(() => import("./BugReportPopup"), {
  preload: true,
  loading: ({ onClose }) => <LoadingPopup label="bug report" onClose={onClose} />,
});

/** TASK-4919: the one bug report popup, and what keeps every report on screen current. */
export default function BugReportHost() {
  const client = useQueryClient();
  const receipt = useBugReportStore((state) => state.receipt);
  const close = useBugReportStore((state) => state.close);
  useEffect(() => onAppEvent("app:bug-report-changed", (detail) => {
    const change = parseBugReportChange(detail);
    if (change) patchBugReport(client, change.receipt, { state: change.state, sent_body: change.sentBody });
  }), [client]);
  useLiveRefresh(() => { void client.invalidateQueries({ queryKey: [BUG_REPORT_KEY] }); }, {});
  return receipt ? <BugReportPopup key={receipt} receipt={receipt} onClose={close} /> : null;
}
