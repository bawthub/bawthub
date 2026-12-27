"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import ConfirmDialog, { type ConfirmTone } from "./ConfirmDialog";

/**
 * Ask before a destructive or irreversible action, in place of the browser's
 * confirm(). The one <ConfirmHost /> in main.tsx renders the question.
 *
 *   if (!(await confirmAction({ title: "Delete this host?", confirmLabel: "Delete host" }))) return;
 *
 * Re-check anything that may have changed while the dialog was open.
 */
export interface ConfirmRequest {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: ConfirmTone;
  confirmPhrase?: string;
}

interface Pending extends ConfirmRequest {
  id: number;
  resolve: (ok: boolean) => void;
}

let queue: readonly Pending[] = [];
let nextId = 0;
const hosts = new Set<() => void>();

function emit(next: readonly Pending[]) {
  queue = next;
  hosts.forEach((listener) => listener());
}

/**
 * Rejects when no host is mounted: a silent "no" would look like a dead button.
 * Aborting `signal` withdraws the question and answers it "no".
 */
export async function confirmAction(request: ConfirmRequest, signal?: AbortSignal): Promise<boolean> {
  if (hosts.size === 0) throw new Error(`No <ConfirmHost /> is mounted to ask "${request.title}"`);
  if (signal?.aborted) return false;
  const id = nextId++;
  const ok = await new Promise<boolean>((resolve) => {
    signal?.addEventListener("abort", () => {
      resolve(false);
      emit(queue.filter((pending) => pending.id !== id));
    }, { once: true });
    emit([...queue, { ...request, id, resolve }]);
  });
  // Also "no" when it was withdrawn just after the click.
  return ok && !signal?.aborted;
}

/** Closing an editor: true at once when nothing is unsaved, else the user's answer. */
export const mayDiscard = async (dirty: boolean, ask?: Pick<ConfirmRequest, "title" | "description">): Promise<boolean> =>
  !dirty || confirmAction({
    ...(ask ?? { title: "Discard unsaved changes?", description: "The editor closes without saving." }),
    confirmLabel: "Discard", cancelLabel: "Keep editing", tone: "warn",
  });

function subscribe(listener: () => void) {
  hosts.add(listener);
  return () => {
    hosts.delete(listener);
    if (hosts.size > 0) return;
    // Nobody is left to answer: cancel rather than leave the callers waiting.
    const open = queue;
    queue = [];
    open.forEach((pending) => pending.resolve(false));
  };
}

const first = () => queue[0];

export function ConfirmHost() {
  const current = useSyncExternalStore(subscribe, first, first);
  if (!current) return null;
  const { id, resolve, ...request } = current;
  const settle = (ok: boolean) => {
    resolve(ok);
    emit(queue.filter((pending) => pending.id !== id));
  };
  return <ConfirmDialog key={id} {...request} open onConfirm={() => settle(true)} onCancel={() => settle(false)} />;
}
