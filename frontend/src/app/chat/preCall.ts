/**
 * The bot whose pre-call view is open in the desktop avatar window, which has
 * no chat URL to carry `?call=ready` (TASK-3798). The browser uses the URL.
 */
import { create } from "zustand";

export const useAvatarPreCall = create<{ bot: string | null }>(() => ({ bot: null }));
