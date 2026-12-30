import { createContext } from "react";

/** A line of a Narrator call that no turn of the bot carried: Narrator's own
 *  words, or the caller's words only Narrator heard. The server saves these
 *  with an `lv-` id, live and in history. */
export const isLiveVoiceLine = (id: string | undefined): boolean => !!id?.startsWith("lv-");

/** True inside the caller's own such line; its author tab says so (TASK-4669). */
export const NarratorOnlyContext = createContext(false);
