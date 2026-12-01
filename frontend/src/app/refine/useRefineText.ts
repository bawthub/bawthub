import { useCallback, useEffect, useRef, useState } from "react";
import { refineText, type RefineOptions } from "./refineText";

export interface RefineOutcome {
  /** Rewritten text on success; null on error or abort. */
  text: string | null;
  /** Error message on failure; null otherwise (also null on abort). */
  error: string | null;
}

export interface UseRefineTextResult {
  /**
   * Run a refinement. Resolves to { text, error } so callers can react to the
   * outcome directly without depending on the async `error` state (which hasn't
   * flushed into their closure yet).
   */
  refine: (options: RefineOptions) => Promise<RefineOutcome>;
  /** Cancel an in-flight refinement. */
  cancel: () => void;
  /** True while a refinement is running. */
  isRefining: boolean;
  /** Last error message, or null. */
  error: string | null;
  /** Clear the current error. */
  clearError: () => void;
}

/**
 * React state wrapper around refineText: tracks loading/error and handles
 * abort + unmount cleanup. UI-agnostic — used by RefineButton and callable
 * directly by any component that wants its own trigger.
 */
export function useRefineText(): UseRefineTextResult {
  const [isRefining, setIsRefining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (mountedRef.current) setIsRefining(false);
  }, []);

  const refine = useCallback(async (options: RefineOptions): Promise<RefineOutcome> => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (mountedRef.current) {
      setIsRefining(true);
      setError(null);
    }

    try {
      const result = await refineText({ ...options, signal: controller.signal });
      if (controller.signal.aborted) return { text: null, error: null };
      return { text: result, error: null };
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
        return { text: null, error: null };
      }
      const msg = err instanceof Error ? err.message : "Failed to refine text";
      if (mountedRef.current) setError(msg);
      return { text: null, error: msg };
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (mountedRef.current && !controller.signal.aborted) setIsRefining(false);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return { refine, cancel, isRefining, error, clearError };
}
