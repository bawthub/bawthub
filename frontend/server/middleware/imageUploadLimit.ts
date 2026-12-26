import { bodyLimit } from "hono/body-limit";

/** Room for a 10 MB image as base64 in JSON; each route still checks the image itself. */
export const imageUploadLimit = bodyLimit({
  maxSize: 15 * 1024 * 1024,
  onError: (c) => c.json({ error: "File too large (max 10MB)" }, 413),
});
