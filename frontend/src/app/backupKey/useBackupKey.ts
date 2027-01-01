import { useQuery, useQueryClient } from "@tanstack/react-query";
import { dispositionName, saveBlob } from "@/app/nativeShell/downloads";
import { apiError, requestJson } from "@/lib/apiClient";
import { backgroundRequest, failureShownByCaller } from "@/lib/backgroundRequest";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";

/**
 * TASK-5096: the recovery file, which holds the keys to this install's backups
 * and the saved logins in them. This status is all that is ever cached: the keys go
 * straight from the reply into a file.
 */
export interface BackupKeyStatus {
  /** False where this install has no recovery file; `reason` says why. */
  available: boolean;
  /** False when this sign-in can't download it here; `reason` says what to do instead. */
  canDownload: boolean;
  reason: string | null;
  /** When an admin said it is saved. Nightly backups are locked from then on. */
  confirmedAt: string | null;
  /** The server won't create the first bot until the file is saved. */
  required?: boolean;
}

export const BACKUP_KEY_ANCHOR = "backup-key";
export const BACKUP_KEY_PAGE = `/settings/updates#${BACKUP_KEY_ANCHOR}`;
export const BACKUP_KEY_QUERY = ["backup-key"] as const;
/** The code a refused first bot carries when the recovery file isn't saved yet. */
export const BACKUP_KEY_NOT_SAVED = "backup_key_not_saved";
const API = "/api/backup-key";

export function useBackupKey(enabled: boolean) {
  const client = useQueryClient();
  useLiveRefresh(() => { void client.invalidateQueries({ queryKey: BACKUP_KEY_QUERY }); }, { enabled });
  return useQuery({
    queryKey: BACKUP_KEY_QUERY,
    queryFn: ({ signal }) => requestJson<BackupKeyStatus>(API, backgroundRequest({ signal }), "Couldn't check the recovery file"),
    enabled,
  });
}

/** Someone still has to save the file before backups are locked. */
export const needsSaving = (key: BackupKeyStatus | undefined): boolean => !!key?.available && !key.confirmedAt;

/** What stops Setup here, in words; null when nothing does. "" while the status is loading or its error is on screen. */
export function backupKeyBlocker(key: BackupKeyStatus | undefined): string | null {
  if (!key) return "";
  return needsSaving(key) && (key.canDownload || key.required) ? "Save the recovery file to go on." : null;
}

/** Saves the recovery file. Null when the person closed the phone's share sheet. */
export async function downloadBackupKey(): Promise<{ downloadId: string; name: string } | null> {
  const response = await fetch(`${API}/download`, failureShownByCaller({ method: "POST", cache: "no-store" }));
  if (!response.ok) throw await apiError(response, "The recovery file couldn't be downloaded");
  const downloadId = response.headers.get("X-Backup-Key-Download");
  if (!downloadId) throw new Error("The recovery file couldn't be downloaded. Try again.");
  const name = dispositionName(response.headers.get("content-disposition")) || "bawthub-recovery.txt";
  return await saveBlob(await response.blob(), name) ? { downloadId, name } : null;
}

export const confirmBackupKey = (downloadId: string) =>
  requestJson<{ confirmedAt: string }>(`${API}/confirm`, failureShownByCaller({
    method: "POST", body: JSON.stringify({ downloadId }),
  }), "BawtHub couldn't record that the file is saved");
