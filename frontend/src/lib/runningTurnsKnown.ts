import { create } from "zustand";

/** The server has listed its running turns since this page loaded. Until then a
 *  bot with none on record may still be working, so don't call it idle. */
export const useRunningTurnsKnown = create(() => ({ known: false }));
