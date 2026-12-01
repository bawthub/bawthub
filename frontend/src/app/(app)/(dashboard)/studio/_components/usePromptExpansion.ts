import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Magic-button state for the Studio composer (TASK-958).
 *
 * `expand` swaps the composer text for the LLM-expanded prompt and remembers
 * what the user typed so `undo` restores it and submit can store it as
 * `original_prompt`. Failures only set `error`: the raw prompt stays
 * submittable.
 */
export function usePromptExpansion(
  prompt: string,
  setPrompt: (text: string) => void,
  onExpand: ((prompt: string, sourceImage?: string) => Promise<string>) | undefined,
  sourceImage?: string,
  initialOriginal: string | null = null,
  onOriginalChange?: (original: string | null) => void,
) {
  const [expanding, setExpanding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [original, setOriginal] = useState<string | null>(initialOriginal);
  useEffect(() => { onOriginalChange?.(original); }, [onOriginalChange, original]);
  const requestId = useRef(0);

  useEffect(() => () => {
    requestId.current += 1; // drop in-flight results after unmount
  }, []);

  const expand = useCallback(async () => {
    const text = prompt.trim();
    if (!onExpand || !text || expanding) return;
    const id = ++requestId.current;
    setExpanding(true);
    setError(null);
    try {
      const expanded = (await onExpand(text, sourceImage)).trim();
      if (id !== requestId.current) return;
      if (!expanded) throw new Error("The model returned an empty prompt");
      // Keep the first original across repeated expansions so undo always
      // returns to what the user actually wrote.
      setOriginal((prev) => prev ?? text);
      setPrompt(expanded);
    } catch (err) {
      if (id !== requestId.current) return;
      setError(err instanceof Error ? err.message : "Prompt expansion failed");
    } finally {
      if (id === requestId.current) setExpanding(false);
    }
  }, [expanding, onExpand, prompt, setPrompt, sourceImage]);

  const undo = useCallback(() => {
    if (original === null) return;
    setPrompt(original);
    setOriginal(null);
    setError(null);
  }, [original, setPrompt]);

  /** Forget the expansion (after submit, a new seed, or clearing the text). */
  const reset = useCallback(() => {
    requestId.current += 1;
    setExpanding(false);
    setOriginal(null);
    setError(null);
  }, []);

  return { expanding, error, original, expand, undo, reset, clearError: () => setError(null) };
}
