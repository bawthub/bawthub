import { useState, useCallback, useRef } from "react";

/**
 * Returns `flashing` (boolean) and `flash()` (trigger).
 * Apply `animate-mutation-flash` CSS class when flashing is true.
 */
export function useMutationFlash(durationMs = 800) {
  const [flashing, setFlashing] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flash = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setFlashing(true);
    timerRef.current = setTimeout(() => setFlashing(false), durationMs);
  }, [durationMs]);

  return { flashing, flash } as const;
}
