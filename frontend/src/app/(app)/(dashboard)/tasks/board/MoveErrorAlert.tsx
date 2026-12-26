import { MOBILE_CHROME_ATTR } from "@/lib/mobileChrome";
import { Notice } from "@/lib/ui/Notice";

/**
 * A failed move, shown under the pager tabs. On phones it pins with the tabs
 * (TASK-1491): sliding it off with the board chrome would hide the failure
 * behind the app nav and make its dismiss button inert.
 */
export function MoveErrorAlert({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <Notice tone="error" size="sm" className="relative z-10 shrink-0" {...{ [MOBILE_CHROME_ATTR]: "pin" }} onDismiss={onDismiss}>{message}</Notice>
  );
}
