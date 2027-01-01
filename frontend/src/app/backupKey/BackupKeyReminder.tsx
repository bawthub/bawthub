import { SECONDARY } from "@/app/start/styles";
import Link from "@/lib/AppLink";
import { Notice } from "@/lib/ui/Notice";
import { useAdminCheck } from "@/lib/useIsAdmin";
import { BACKUP_KEY_PAGE, needsSaving, useBackupKey } from "./useBackupKey";

/** Home's line to an admin until the recovery file is saved: backups aren't locked before that. */
export function BackupKeyReminder() {
  const { isAdmin, checked } = useAdminCheck();
  const { data } = useBackupKey(isAdmin && checked);
  if (!isAdmin || !needsSaving(data)) return null;
  return (
    <Notice tone="warning" title="Your backups aren’t locked yet"
      action={<Link href={BACKUP_KEY_PAGE} className={SECONDARY}>Save the file</Link>}>
      Download your recovery file and confirm you’ve saved it. From then on, BawtHub encrypts each new backup and keeps the keys out of it.
    </Notice>
  );
}
