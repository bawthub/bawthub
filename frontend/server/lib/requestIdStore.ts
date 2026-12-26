import { AsyncLocalStorage } from "node:async_hooks";

/** The id of the request being answered, for code that is never handed its context. Set by requestLogger. */
export const requestIdStore = new AsyncLocalStorage<string>();
