import { settingsChange, type AvatarSettingsChange, type AvatarSettingsFields } from "@/lib/avatarSettings";

const SAVE_DELAY_MS = 400;

/**
 * Saves one model's settings after edits, a moment after the last one, sending
 * only what differs from what was last saved. `edited` is false for a change
 * nobody made here (loading, defaults filled in from the model): that is never
 * saved, or it would undo an edit another open page just made.
 */
export function createSettingsSaver(send: (change: AvatarSettingsChange) => Promise<boolean>) {
  let saved: AvatarSettingsFields | null = null;
  /** The next save. `wholeLook`: a preset was put on, so it replaces the whole look. */
  let waiting: { next: AvatarSettingsFields; wholeLook: boolean } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Edits not yet stored, so `saved` must stay what the server has. */
  let unsaved = false;
  /** Saves handed to the queue and not finished. */
  let queued = 0;
  /** A preset was put on; the next settings we're given are its look. */
  let picked = false;
  /** A save that replaced the whole look failed, so the one after it must. */
  let owed = false;
  let queue: Promise<void> = Promise.resolve();

  const drop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    waiting = null;
  };
  const flush = (): Promise<void> => {
    if (!waiting) return queue;
    const { next, wholeLook } = waiting;
    drop();
    queued++;
    // One at a time: the next save is worked out from what this one stored.
    queue = queue.then(async () => {
      const whole = wholeLook || owed;
      const change = saved && settingsChange(saved, next, whole);
      const failed = !!change && !(await send(change));
      owed = failed && whole;
      queued--;
      if (failed) return;
      saved = next;
      if (!waiting && !queued) unsaved = false;
    });
    return queue;
  };
  return {
    changed(next: AvatarSettingsFields, edited: boolean) {
      if (!edited && !unsaved) { saved = next; return; }
      unsaved = true;
      const wholeLook = picked || !!waiting?.wholeLook;
      picked = false;
      drop();
      waiting = { next, wholeLook };
      timer = setTimeout(() => void flush(), SAVE_DELAY_MS);
    },
    /** Call before `changed` when a preset is put on, maybe the one already on:
     *  that save replaces the saved look. */
    presetPicked() { picked = true; },
    /** Save now instead of a moment from now. */
    flush,
    /** Forget edits not sent yet: the model is gone. */
    drop,
  };
}
