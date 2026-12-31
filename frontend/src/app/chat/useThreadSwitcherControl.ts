import { useCallback, useState } from "react";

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

  return { open, initialBot, show, close };
}
