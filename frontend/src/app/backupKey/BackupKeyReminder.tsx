import { SECONDARY } from "@/app/start/styles";
import Link from "@/lib/AppLink";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { usePreference, usePreferences } from "@/lib/preferences";
import { Notice } from "@/lib/ui/Notice";
import { useAdminCheck } from "@/lib/useIsAdmin";
import { BACKUP_KEY_PAGE, needsSaving, useBackupKey } from "./useBackupKey";
import { useNightlyBackup } from "./useNightlyBackup";

export function BackupKeyReminder() {
  const { isAdmin, checked } = useAdminCheck();
  const { loading } = usePreferences();
  const [hidden, hide] = usePreference(ACCOUNT_PREF_KEYS.backupReminderHidden, false);
  const eligible = isAdmin && checked && !loading && !hidden;
  const nightly = useNightlyBackup(eligible);
  const enabled = eligible && nightly.isSuccess && nightly.data.report?.enabled === true;
  const { data } = useBackupKey(enabled);
  if (!enabled || !needsSaving(data)) return null;
  return (
    <Notice tone="warning" title="Your nightly backups aren’t locked yet" onDismiss={() => hide(true)}
      action={<Link href={BACKUP_KEY_PAGE} className={SECONDARY}>Save the file</Link>}>
      Download your recovery file and confirm you’ve saved it. From then on, BawtHub encrypts each new backup and keeps the keys out of it.
    </Notice>
  );
}
