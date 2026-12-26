import { useState } from "react";
import {
  formatOrphanExecutionNotice, parseOrphanExecution, parseOrphanPreview, toolsApi, type OrphanCleanupResult,
} from "@/app/tools/api";
import { notify } from "@/lib/notifications/notify";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { serverErrorAlreadyShown } from "@/lib/requestError";

export interface OrphanCleanup {
  preview: OrphanCleanupResult | null;
  previewing: boolean;
  cleaning: boolean;
  scan: () => Promise<void>;
  clean: () => Promise<void>;
}

/** Previews leftover partitions of deleted bots, then drops exactly what the preview showed. */
export function useOrphanCleanup(): OrphanCleanup {
  const [preview, setPreview] = useState<OrphanCleanupResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const scan = async () => {
    setPreviewing(true);
    setPreview(null);
    try {
      setPreview(parseOrphanPreview(await toolsApi.cleanupOrphans(true)));
    } catch (err) {
      notifyRequestFailure(err, "Preview failed");
    } finally {
      setPreviewing(false);
    }
  };

  const clean = async () => {
    if (!preview || preview.manifest.counts.proposed === 0) return;
    setCleaning(true);
    try {
      // Re-preview before the destructive request so a rolled-back/legacy API
      // cannot be used with a stale digest or digestless response.
      const current = parseOrphanPreview(await toolsApi.cleanupOrphans(true));
      if (current.manifest.sha256 !== preview.manifest.sha256) {
        throw new Error("Cleanup preview changed; inspect and confirm again.");
      }
      const notice = formatOrphanExecutionNotice(parseOrphanExecution(await toolsApi.cleanupOrphans(false, current.manifest.sha256)));
      notify[notice.tone](notice.message);
    } catch (err) {
      if (serverErrorAlreadyShown(err)) {
        // A global transport/server toast cannot say whether execution committed.
        notify.warning("If cleanup execution was sent, inspect the server journal before retrying.");
      } else {
        notify.error(`${err instanceof Error ? err.message : "Cleanup failed."} If execution was sent, inspect the server journal before retrying.`);
      }
    } finally {
      setPreview(null);
      setCleaning(false);
    }
  };

  return { preview, previewing, cleaning, scan, clean };
}
