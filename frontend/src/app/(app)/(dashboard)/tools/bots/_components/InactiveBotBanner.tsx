import { Power } from "lucide-react";
import { INACTIVE_CONSEQUENCE } from "@/app/tools/botTagAssignment";
import { Button } from "@/lib/ui";

/** Shown while the edited bot carries the `inactive` tag (TASK-1329, BOT_TAGS.md §3/§9). */
export function InactiveBotBanner({ onReactivate, reactivating }: { onReactivate: () => void; reactivating: boolean }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300/25 bg-amber-400/10 px-3 py-2 text-caption text-amber-100">
      <p className="min-w-0 flex-1">
        <span className="font-medium">Inactive.</span> {INACTIVE_CONSEQUENCE}
      </p>
      <Button size="sm" variant="secondary" loading={reactivating} disabled={reactivating} onClick={onReactivate}>
        <Power className="h-3.5 w-3.5" />
        Reactivate
      </Button>
    </div>
  );
}
