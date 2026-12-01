/** Container builds address voice through the same-origin Hono proxy. */
export function usesVoiceProxy(): boolean {
  return ["true", "1"].includes((import.meta.env?.VITE_IN_DOCKER ?? "").toLowerCase());
}
