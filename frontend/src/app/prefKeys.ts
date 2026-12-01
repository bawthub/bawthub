/**
 * Shared preference key constants.
 *
 * Plain module — NO `"use client"` directive. Server components and route
 * handlers must import keys from here, not from `useLastBot.ts` or any other
 * `"use client"` file. Importing a string constant from a `"use client"`
 * module on the server side gets it replaced with a client-reference proxy
 * (effectively a function) at runtime, which then silently fails any code
 * that expects a string — including the Prisma where-clause in
 * `getServerPreference`. Symptom: bare `/chat` always redirects to
 * `bots[0]` (alphabetically "byte") because the pref read throws
 * `[object Function]` instead of returning the saved slug.
 */

export const LAST_BOT_PREF_KEY = "bawthub-selected-bot";
