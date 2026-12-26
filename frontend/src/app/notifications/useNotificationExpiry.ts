import { useEffect } from "react";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";

/** Wall-clock expiry survives unmounted toasts, disabled animations and hover.
 * Dismissal only hides the notice; history and the underlying work are untouched. */
export function useNotificationExpiry() {
  const notifications = useNotificationStore((s) => s.notifications);
  const expire = useNotificationStore((s) => s.expire);
  useEffect(() => {
    const deadlines = notifications.flatMap((n) => n.durationMs === null ? [] : [n.createdAt + n.durationMs]);
    if (!deadlines.length) return;
    const check = () => expire(Date.now());
    const timer = window.setTimeout(check, Math.max(0, Math.min(...deadlines) - Date.now()));
    // Background tabs may throttle timers; reconcile immediately on return.
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [notifications, expire]);
}
