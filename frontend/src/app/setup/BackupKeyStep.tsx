import { BackupKeyPanel } from "@/app/backupKey/BackupKeyPanel";
import type { useBackupKey } from "@/app/backupKey/useBackupKey";
import { failureText } from "@/lib/apiClient";
import { SECONDARY } from "@/app/start/styles";
import { Notice } from "@/lib/ui/Notice";

/** Saving the recovery file before the bots are made (TASK-5096). */
export function BackupKeyStep({ backupKey }: { backupKey: ReturnType<typeof useBackupKey> }) {
  const { data, error, isFetching, refetch } = backupKey;
  if (data) return <BackupKeyPanel status={data} />;
  if (!error) return <p role="status" className="text-reading text-white/75">Checking your backups…</p>;
  return (
    <div className="space-y-3">
      <Notice tone="error" title="The recovery file couldn’t be checked.">{failureText(error)}</Notice>
      <button type="button" disabled={isFetching} onClick={() => void refetch()} className={SECONDARY}>Try again</button>
    </div>
  );
}
