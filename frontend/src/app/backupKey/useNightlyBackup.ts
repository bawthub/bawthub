import { useQuery } from "@tanstack/react-query";
import { requestJson } from "@/lib/apiClient";
import { backgroundRequest } from "@/lib/backgroundRequest";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";

type Report = {
  enabled: boolean;
  kind: "off" | "pending" | "local" | "both" | "failed" | "partial" | "missed" | "running";
  folder: string | null; second: string | null; copiedAt: string | null;
  status: { startedAt: string | null; lastGoodAt: string | null; message: string | null };
  at: string | null; keep: number | null; kib: number | null;
};

export function useNightlyBackup(enabled = true) {
  const query = useQuery({
    enabled, queryKey: ["nightly-backup"],
    queryFn: ({ signal }) => requestJson<{ report: Report | null }>("/api/backup-key/nightly", backgroundRequest({ signal }), "Couldn’t read the backup status"),
  });
  useLiveRefresh(() => { if (enabled) void query.refetch(); }, { resync: true });
  return query;
}
