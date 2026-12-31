import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, requestJson } from "@/lib/apiClient";
import { backgroundRequest } from "@/lib/backgroundRequest";
import { asSentence } from "@/lib/asSentence";
import { confirmAction } from "@/lib/ui/confirmAction";
import { revertChange } from "./revertChange";

/** Writing a prompt from a description, or changing the prompt as asked. */
export type WriterJob = "write" | "change";
interface Step { job: WriterJob; before: string; after: string }

/** `settled` goes up when the box is put back to the saved prompt: by Save, Discard or a reload. */
export interface SavedPrompt { prompt: string; settled: number }

interface WriterState {
  /** The text this state is about; anything else in the box was put there by the user. */
  text: string;
  /** What the model did to the text, oldest first. Undo takes back the last one. */
  steps: Step[];
  settled: number;
  busy: WriterJob | null;
  failed: { job: WriterJob; reason: string } | null;
}

export interface PromptWriter extends Pick<WriterState, "busy" | "failed"> {
  /** What Undo would take back. */
  last: WriterJob | null;
  /** Turn the description in the box into a full prompt. */
  write: () => void;
  /** Change the prompt in the box as asked. True once it has. */
  change: (request: string) => Promise<boolean>;
  /** Take back the last change. False if the user kept their edits instead. */
  undo: () => Promise<boolean>;
  /** The reason for a failure has been read. */
  clearFailure: () => void;
  /** Stop a request under way and leave the text as it is. */
  cancel: () => void;
}

function reasonFor(error: unknown): string {
  const reason = error instanceof ApiError ? error.message.trim() : "";
  // What a proxy says for a server that is down or restarting.
  if (!reason || /^(bad gateway|gateway time-?out)$/i.test(reason)) return "The server didn't answer.";
  return asSentence(reason);
}

/**
 * The model's help with a bot's prompt. It only ever runs when asked, saves
 * nothing, and never loses the user's own words.
 */
export function usePromptWriter({ text, name, bot, onText, saved }: {
  text: string;
  name: string;
  /** The existing bot whose prompt this is, so an automatic model stays one that may see it. */
  bot?: string;
  /** Replace the box's text. Other fields may have changed since the request began. */
  onText: (text: string) => void;
  /** An existing bot's saved prompt. Once saved or discarded there is nothing to undo; matching it isn't enough. */
  saved?: SavedPrompt | null;
}): PromptWriter {
  const settled = saved?.settled ?? 0;
  const [state, setState] = useState<WriterState>({ text, steps: [], settled, busy: null, failed: null });
  let current = state;
  // An answer to the old text no longer fits, so changing it also ends the request.
  if (text !== current.text) current = { ...current, text, steps: text ? current.steps : [], busy: null, failed: null };
  // A change that arrived while Save was running isn't saved, so it can still be undone.
  if (settled !== current.settled) current = { ...current, settled, steps: text === saved?.prompt ? [] : current.steps };
  if (current !== state) setState(current);
  const { steps, busy, failed } = current;

  const request = useRef<AbortController | null>(null);
  const abort = useCallback(() => {
    request.current?.abort();
    request.current = null;
  }, []);
  useEffect(() => abort, [abort]);
  useEffect(() => { if (!busy) abort(); }, [busy, abort]);

  const latestText = useRef(text);
  useEffect(() => { latestText.current = text; }, [text]);

  const run = async (job: WriterJob, body: { name?: string; change?: string }): Promise<boolean> => {
    if (request.current || !text.trim()) return false;
    const controller = new AbortController();
    request.current = controller;
    const fail = (reason: string) => setState((now) => ({ ...now, busy: null, failed: { job, reason } }));
    setState((now) => ({ ...now, busy: job, failed: null }));
    try {
      // The reason is shown beside the button, so the global error toast stays quiet.
      const { prompt } = await requestJson<{ prompt: string }>("/api/chat/proxy/v1/bots/prompt/write", backgroundRequest({
        method: "POST",
        body: JSON.stringify({ text, ...body, ...(bot ? { usage_bot_id: bot } : {}) }),
        signal: controller.signal,
      }));
      if (request.current !== controller) return false;
      if (job === "change" && prompt.trim() === text.trim()) {
        fail("The model sent it back unchanged. Try asking another way.");
        return false;
      }
      onText(prompt);
      setState((now) => ({ ...now, text: prompt, steps: [...now.steps, { job, before: text, after: prompt }], busy: null, failed: null }));
      return true;
    } catch (error) {
      if (request.current === controller) fail(reasonFor(error));
      return false;
    } finally {
      if (request.current === controller) request.current = null;
    }
  };

  const undo = async (): Promise<boolean> => {
    const step = steps.at(-1);
    if (!step || busy) return false;
    let next = revertChange(text, step.before, step.after);
    if (next === null) {
      const ok = await confirmAction({
        title: "Undo your edits too?",
        description: "You changed the same part of the prompt afterwards, so undoing this also removes what you typed since.",
        confirmLabel: "Undo both", cancelLabel: "Keep my edits", tone: "warn",
      });
      if (!ok || latestText.current !== text) return false;
      next = step.before;
    }
    onText(next);
    setState((now) => ({ ...now, text: next, steps: steps.slice(0, -1), busy: null, failed: null }));
    return true;
  };

  return {
    busy, failed,
    last: steps.at(-1)?.job ?? null,
    write: () => void run("write", name.trim() ? { name: name.trim() } : {}),
    change: (change) => run("change", { change }),
    undo,
    clearFailure: () => setState((now) => now.failed ? { ...now, failed: null } : now),
    cancel: () => {
      abort();
      setState((now) => now.busy ? { ...now, busy: null } : now);
    },
  };
}
