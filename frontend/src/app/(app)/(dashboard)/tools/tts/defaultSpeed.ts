/**
 * TASK-4962: the site's speech speed, for bots and voices with none of their
 * own. Every read or save of the voice settings notes it here, so each place
 * that offers "Default" shows the same number.
 */
import { create } from "zustand";
import { forgetListedClips } from "@/app/voiceCatalog/useVoiceAudition";

const useStore = create<{ speed: number }>(() => ({ speed: 1 }));

export function noteDefaultSpeed(speed: number | undefined) {
  if (speed === undefined || speed === useStore.getState().speed) return;
  useStore.setState({ speed });
  // Kept samples were spoken at the old one.
  forgetListedClips();
}

export const useDefaultSpeed = () => useStore((s) => s.speed);
