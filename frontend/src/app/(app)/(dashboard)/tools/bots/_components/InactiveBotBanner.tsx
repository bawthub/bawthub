import { Power } from "lucide-react";
import { INACTIVE_CONSEQUENCE } from "@/app/tools/botTagAssignment";
import { Button, Notice } from "@/lib/ui";

/** Shown while the edited bot carries the `inactive` tag (TASK-1329, BOT_TAGS.md §3/§9). */
export function InactiveBotBanner({ onReactivate, reactivating }: {
  /** Left out for someone who isn't an admin. */
  onReactivate?: () => void;
  reactivating: boolean;
}) {
  return (
    <Notice tone="warning" size="sm" action={onReactivate && <Button size="sm" variant="secondary" loading={reactivating} disabled={reactivating} onClick={onReactivate}>
        <Power className="h-3.5 w-3.5" />
        Reactivate
      </Button>}>
        <span className="font-medium">Inactive.</span> {INACTIVE_CONSEQUENCE}
      </Notice>
  );
}
