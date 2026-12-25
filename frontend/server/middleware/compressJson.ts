import { compress } from "hono/compress";

/** JSON answers only: event streams, audio and files must pass through as they are. */
export const compressJson = () => compress({ contentTypeFilter: /^application\/json\b/i });
