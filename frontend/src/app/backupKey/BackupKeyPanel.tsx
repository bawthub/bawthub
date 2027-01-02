import { useQueryClient } from "@tanstack/react-query";
import { Check, Download, Loader2 } from "lucide-react";
import { useState } from "react";
import { canShareDownloads } from "@/app/nativeShell/downloads";
import { PRIMARY, SECONDARY } from "@/app/start/styles";
import { ApiError, failureText } from "@/lib/apiClient";
import { Notice } from "@/lib/ui/Notice";
import { BACKUP_KEY_QUERY, confirmBackupKey, downloadBackupKey, type BackupKeyStatus } from "./useBackupKey";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });

/**
 * What the recovery file is for, and saving it: download it, then say it is
 * somewhere safe. Setup and Settings show the same one. Only the second press
 * locks the nightly backups, and any failure starts over from the download.
 */
export function BackupKeyPanel({ status, inSettings = false }: { status: BackupKeyStatus; inSettings?: boolean }) {
  const client = useQueryClient();
  const [downloaded, setDownloaded] = useState<{ downloadId: string; name: string } | null>(null);
  const [busy, setBusy] = useState<"download" | "confirm" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { confirmedAt } = status;

  async function run(kind: "download" | "confirm", work: () => Promise<void>) {
    setBusy(kind);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setDownloaded(null);
      setProblem(error instanceof ApiError && error.status === 409 ? "That download is no longer valid. Download the file again."
        : failureText(error) ?? "Something went wrong. Download the file again.");
      // The answer may have been lost after the server recorded it.
      if (kind === "confirm") void client.invalidateQueries({ queryKey: BACKUP_KEY_QUERY });
    } finally {
      setBusy(null);
    }
  }
  const download = () => run("download", async () => {
    setDownloaded(null);
    const saved = await downloadBackupKey();
    if (saved) setDownloaded(saved);
    else setProblem("The file wasn’t saved. Download it again.");
  });
  const confirm = (downloadId: string) => run("confirm", async () => {
    const saved = await confirmBackupKey(downloadId);
    // A check already on its way would put the older answer back.
    await client.cancelQueries({ queryKey: BACKUP_KEY_QUERY });
    client.setQueryData<BackupKeyStatus>(BACKUP_KEY_QUERY, (now) => ({ ...(now ?? status), confirmedAt: saved.confirmedAt }));
    setDownloaded(null);
  });

  if (!status.available) {
    return <Notice tone="info" title="There’s no recovery file to save here">{status.reason}</Notice>;
  }
  return (
    <div className="space-y-4 text-body leading-6 text-white/75">
      {confirmedAt ? (
        <Notice tone="success" live={false} title={`Saved on ${day(confirmedAt)}`}>New backups are encrypted and don’t contain the keys. This file opens them.</Notice>
      ) : null}
      <ul className="list-disc space-y-2 pl-5 marker:text-white/35">
        <li><strong className="font-semibold text-white/90">It opens your backups.</strong> It holds the key to your locked backups and the key to the saved logins inside them. Without it, neither can be read on another computer.</li>
        <li><strong className="font-semibold text-white/90">BawtHub can’t recover it.</strong> If you lose both this file and the computer running BawtHub, every locked backup is lost for good, chats included.</li>
        <li><strong className="font-semibold text-white/90">Keep it away from your backups.</strong> A password manager or a USB stick in a drawer works. Anyone who has this file and a backup can read everything in it.</li>
      </ul>
      {confirmedAt ? null : (
        <p>Until you confirm you’ve saved the file, anyone who copies a new backup can read it.</p>
      )}
      <Notice tone="warning" title="Older backups aren’t locked">
        Backups made before this, including second copies, may still contain the key to your saved logins. Anyone who copies one can read it. They stay until they age out or you delete them.
      </Notice>
      {status.canDownload ? (
        <div className="space-y-3">
          {problem ? <Notice tone="error">{problem}</Notice> : null}
          {inSettings && downloaded && !confirmedAt ? (
            <Notice tone="warning" live title="Step 2 of 2: Confirm before you leave">
              Find <strong className="[overflow-wrap:anywhere]">{downloaded.name}</strong> where you saved it, separate from your backups. Then choose “I’ve saved it somewhere safe” below. Downloading alone doesn’t turn on encryption.
            </Notice>
          ) : downloaded ? (
            <p role="status" className="[overflow-wrap:anywhere]">
              Check that you can find <strong className="font-semibold text-white/90">{downloaded.name}</strong> where you saved it. Keep it separate from your backups.
              {confirmedAt ? null : " Then confirm it here."}
            </p>
          ) : null}
          {canShareDownloads() ? <p>Your phone will ask what to do with the file. Choose <strong className="font-semibold text-white/90">Save to Files</strong>. Don’t send it to anyone.</p> : null}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap">
            <button type="button" disabled={busy !== null} onClick={() => void download()} className={downloaded || confirmedAt ? SECONDARY : PRIMARY}>
              {busy === "download" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
              {downloaded || confirmedAt ? "Download again" : "Download the recovery file"}
            </button>
            {downloaded && !confirmedAt ? (
              <button type="button" disabled={busy !== null} onClick={() => void confirm(downloaded.downloadId)} className={PRIMARY}>
                {busy === "confirm" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                I’ve saved it somewhere safe
              </button>
            ) : null}
          </div>
        </div>
      ) : status.reason ? <Notice tone="info">{status.reason}</Notice> : null}
    </div>
  );
}
