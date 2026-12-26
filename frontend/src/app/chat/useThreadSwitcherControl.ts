import { useCallback, useEffect, useState } from "react";
import { onAppEvent } from "@/lib/appEvents";

export function useThreadSwitcherControl() {
  const [open, setOpen] = useState(false);
  const [initialBot, setInitialBot] = useState<string | null>(null);

  const show = useCallback((botId?: string | null) => {
    setInitialBot(botId?.trim() || null);
    setOpen(true);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    setInitialBot(null);
  }, []);

  useEffect(() => {
    return onAppEvent("app:open-thread-switcher", (detail, event) => {
      // Acknowledge the request so openThreadSwitcher() reports it handled and
      // external callers (bot rail on non-chat pages) skip their navigation
      // fallback.
      event.preventDefault();
      show(detail?.botId);
    });
  }, [show]);

  return { open, initialBot, show, close };
}
