import { createContext } from "react";

/** A line of a Narrator call that no turn of the bot carried: Narrator's own
 *  words, or the caller's words only Narrator heard. The server saves these
 *  with an `lv-` id, live and in history. With `lv-app-` they are what the call
 *  did on screen by itself (TASK-4746), which the caller said to the bot. */
export const isLiveVoiceLine = (id: string | undefined): boolean => !!id?.startsWith("lv-");

/** A line of the app's own Narrator, which borrows the bot's voice (TASK-4751). */
export const isAppNarrator = (id: string | undefined) => /^lv-(own|app)-/.test(id ?? "");

/** Who said a line: the app's Narrator, or OpenAI's voice. */
export const narratorName = (id: string | undefined) => (isAppNarrator(id) ? "Narrator" : "OpenAI Narrator");

/** The caller's words that OpenAI's voice heard and the bot didn't. */
export const heardByOpenAIOnly = (id: string | undefined) => isLiveVoiceLine(id) && !id!.startsWith("lv-app-");

/** True inside the caller's own such line; its author tab says so (TASK-4669). */
export const NarratorOnlyContext = createContext(false);
