import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, requestJson } from "@/lib/apiClient";
import { backgroundRequest } from "@/lib/backgroundRequest";
import { asSentence } from "@/lib/asSentence";

export type WriterState =
  | { kind: "idle" }
  | { kind: "writing" }
  /** The box holds the written prompt; `original` is what Undo brings back. */
  | { kind: "written"; original: string }
  | { kind: "failed"; reason: string };

export interface PromptWriter {
  state: WriterState;
  write: () => void;
  undo: () => void;
  /** The user typed in the box. */
  edited: (text: string) => void;
  /** Stop a write under way and leave the text as it is. */
  cancel: () => void;
}

const IDLE: WriterState = { kind: "idle" };

function reasonFor(error: unknown): string {
  const reason = error instanceof ApiError ? error.message.trim() : "";
  if (!reason) return "The server didn't answer.";
  return asSentence(reason);
}

/**
 * "Write the prompt for me": turns what the user typed into a full system
 * prompt. Only ever runs when asked, and never loses the user's own words.
 */
export function usePromptWriter({ text, name, onText }: {
  text: string;
  name: string;
  /** Replace the box's text. Other fields may have changed since the write began. */
  onText: (text: string) => void;
}): PromptWriter {
  const [state, setState] = useState<WriterState>(IDLE);
  const request = useRef<AbortController | null>(null);
  const abort = useCallback(() => {
    request.current?.abort();
    request.current = null;
  }, []);
  useEffect(() => abort, [abort]);

  const write = async () => {
    if (request.current || !text.trim()) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ kind: "writing" });
    try {
      // The reason is shown beside the button, so the global error toast stays quiet.
      const { prompt } = await requestJson<{ prompt: string }>("/api/chat/proxy/v1/bots/prompt/write", backgroundRequest({
        method: "POST",
        body: JSON.stringify({ text, ...(name.trim() ? { name: name.trim() } : {}) }),
        signal: controller.signal,
      }));
      if (request.current !== controller) return;
      onText(prompt);
      setState({ kind: "written", original: text });
    } catch (error) {
      if (request.current === controller) setState({ kind: "failed", reason: reasonFor(error) });
    } finally {
      if (request.current === controller) request.current = null;
    }
  };

  return {
    state,
    write: () => void write(),
    undo: () => {
      if (state.kind !== "written") return;
      onText(state.original);
      setState(IDLE);
    },
    edited: (next) => {
      onText(next);
      if (state.kind === "failed" || !next) setState(IDLE);
    },
    cancel: () => {
      abort();
      if (state.kind === "writing") setState(IDLE);
    },
  };
}
