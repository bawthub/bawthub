import { useCallback, useEffect, useState } from "react";
import {
  OPEN_THREAD_SWITCHER_EVENT,
  type OpenThreadSwitcherDetail,
} from "./threadSwitcherEvents";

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
    const openFromApp = (event: Event) => {
      // Acknowledge the request so openThreadSwitcher() reports it handled and
      // external callers (bot rail on non-chat pages) skip their navigation
      // fallback.
      event.preventDefault();
      const detail = (event as CustomEvent<OpenThreadSwitcherDetail>).detail;
      show(detail?.botId);
    };
    window.addEventListener(OPEN_THREAD_SWITCHER_EVENT, openFromApp);
    return () => window.removeEventListener(OPEN_THREAD_SWITCHER_EVENT, openFromApp);
  }, [show]);

  return { open, initialBot, show, close };
}
